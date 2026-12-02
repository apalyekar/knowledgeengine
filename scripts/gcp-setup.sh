#!/usr/bin/env bash
# Idempotent GCP setup for the Knowledge Engine prototype (spec sections 12.1 to 12.6).
# Usage: BILLING_ACCOUNT=XXXXXX-XXXXXX-XXXXXX [PROJECT_ID=answer-engine-demo] [REGION=us-central1] bash scripts/gcp-setup.sh
# The project must already exist and you must be logged in with `gcloud auth login`.
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-answer-engine-demo}"
REGION="${REGION:-us-central1}"
BILLING_ACCOUNT="${BILLING_ACCOUNT:-}"
BUCKET="${PROJECT_ID}-sources"
REPO="answer-engine"
SA_NAME="answer-engine-run"
SA_EMAIL="${SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
BUDGET_NAME="answer-engine-budget"

log() { printf '\n==> %s\n' "$*"; }

if [[ -z "$BILLING_ACCOUNT" ]]; then
  echo "BILLING_ACCOUNT is required, for example: BILLING_ACCOUNT=012345-6789AB-CDEF01 bash scripts/gcp-setup.sh" >&2
  echo "Find yours with: gcloud billing accounts list" >&2
  exit 1
fi
command -v gcloud >/dev/null || { echo "gcloud CLI not found. Install it first: https://cloud.google.com/sdk/docs/install" >&2; exit 1; }
command -v openssl >/dev/null || { echo "openssl not found, it is needed to generate secrets." >&2; exit 1; }

if ! gcloud projects describe "$PROJECT_ID" >/dev/null 2>&1; then
  echo "Project $PROJECT_ID not found or not accessible. Create it first: gcloud projects create $PROJECT_ID" >&2
  exit 1
fi
gcloud config set project "$PROJECT_ID" >/dev/null

log "Linking billing account"
gcloud billing projects link "$PROJECT_ID" --billing-account="$BILLING_ACCOUNT" >/dev/null

log "Enabling APIs"
# The 13 APIs from spec 12.2, plus billingbudgets which the budget step needs.
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  firestore.googleapis.com \
  storage.googleapis.com \
  secretmanager.googleapis.com \
  aiplatform.googleapis.com \
  discoveryengine.googleapis.com \
  dlp.googleapis.com \
  modelarmor.googleapis.com \
  cloudtrace.googleapis.com \
  logging.googleapis.com \
  monitoring.googleapis.com \
  billingbudgets.googleapis.com

log "Firestore database (default, Native mode, $REGION)"
if gcloud firestore databases describe --database='(default)' >/dev/null 2>&1; then
  echo "Already exists."
else
  gcloud firestore databases create --location="$REGION" --type=firestore-native
fi

log "Cloud Storage bucket gs://$BUCKET"
if gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  echo "Already exists."
else
  gcloud storage buckets create "gs://$BUCKET" --location="$REGION" \
    --uniform-bucket-level-access --public-access-prevention
fi
LIFECYCLE_FILE="$(mktemp)"
trap 'rm -f "$LIFECYCLE_FILE"' EXIT
cat > "$LIFECYCLE_FILE" <<JSON
{"rule": [{"action": {"type": "Delete"}, "condition": {"age": 30}}]}
JSON
gcloud storage buckets update "gs://$BUCKET" --lifecycle-file="$LIFECYCLE_FILE"

log "Artifact Registry repository $REPO"
if gcloud artifacts repositories describe "$REPO" --location="$REGION" >/dev/null 2>&1; then
  echo "Already exists."
else
  gcloud artifacts repositories create "$REPO" --repository-format=docker --location="$REGION" \
    --description="Answer Engine images"
fi

log "Service account $SA_EMAIL"
if gcloud iam service-accounts describe "$SA_EMAIL" >/dev/null 2>&1; then
  echo "Already exists."
else
  gcloud iam service-accounts create "$SA_NAME" --display-name="Answer Engine runtime"
  # Allow IAM propagation before the first binding.
  sleep 10
fi

log "Custom role for reranking and grounding checks"
# roles/discoveryengine.user does not include rankingConfigs.rank or groundingConfigs.check,
# so a minimal custom role grants exactly those two permissions.
if ! gcloud iam roles describe answerEngineRankGround --project="$PROJECT_ID" >/dev/null 2>&1; then
  gcloud iam roles create answerEngineRankGround --project="$PROJECT_ID" \
    --title="Answer Engine rank and ground" \
    --description="Rerank search results and check answer grounding" \
    --permissions=discoveryengine.rankingConfigs.rank,discoveryengine.groundingConfigs.check \
    --stage=GA >/dev/null
fi
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$SA_EMAIL" --role="projects/$PROJECT_ID/roles/answerEngineRankGround" --condition=None >/dev/null
echo "Granted projects/$PROJECT_ID/roles/answerEngineRankGround"

log "Project level roles"
for ROLE in \
  roles/datastore.user \
  roles/aiplatform.user \
  roles/discoveryengine.user \
  roles/dlp.user \
  roles/dlp.inspectTemplatesReader \
  roles/modelarmor.user \
  roles/cloudtrace.agent \
  roles/logging.logWriter \
  roles/monitoring.metricWriter; do
  gcloud projects add-iam-policy-binding "$PROJECT_ID" \
    --member="serviceAccount:$SA_EMAIL" --role="$ROLE" --condition=None >/dev/null
  echo "Granted $ROLE"
done

log "Bucket scoped role"
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member="serviceAccount:$SA_EMAIL" --role=roles/storage.objectAdmin >/dev/null

log "Secrets"
for SECRET in SESSION_SECRET API_KEY_PEPPER; do
  if gcloud secrets describe "$SECRET" >/dev/null 2>&1; then
    echo "$SECRET already exists, keeping its value."
  else
    openssl rand -base64 32 | tr -d '\n' | gcloud secrets create "$SECRET" \
      --replication-policy=automatic --data-file=-
  fi
  gcloud secrets add-iam-policy-binding "$SECRET" \
    --member="serviceAccount:$SA_EMAIL" --role=roles/secretmanager.secretAccessor >/dev/null
done

log "Budget $BUDGET_NAME (5 USD, alerts at 50, 90, 100 percent)"
EXISTING_BUDGET="$(gcloud billing budgets list --billing-account="$BILLING_ACCOUNT" \
  --filter="displayName=$BUDGET_NAME" --format='value(name)' 2>/dev/null || true)"
if [[ -n "$EXISTING_BUDGET" ]]; then
  echo "Already exists."
else
  gcloud billing budgets create --billing-account="$BILLING_ACCOUNT" \
    --display-name="$BUDGET_NAME" --budget-amount=5USD \
    --filter-projects="projects/$PROJECT_ID" \
    --threshold-rule=percent=0.5 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0
fi

cat <<DONE

Setup finished for project $PROJECT_ID.
Next: create the Firestore vector indexes, the Model Armor template and the DLP template (README.md, Google Cloud steps 5 to 7).
DONE
