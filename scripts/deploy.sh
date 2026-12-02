#!/usr/bin/env bash
# Builds the container with Cloud Build and deploys the Cloud Run service `answer-engine` (spec 12.3, 12.6).
#
# Usage: [PROJECT_ID=answer-engine-demo] [REGION=us-central1] [VERSION=...] bash scripts/deploy.sh
#
# Optional settings:
#   VERSION                  Image tag. Default: <package version>_<short commit>, for example 0.1.0_1a2b3c4.
#   APP_VERSION              Shown in the footer. Default: the package version, for example 0.1.0.
#   PRESENTER_WORKSPACE_IDS  Comma separated workspace ids exempt from the per workspace AI cap. Default: none.
#   CPU_ALWAYS_ON            1 (default) keeps CPU allocated between requests so trace spans finish exporting;
#                            0 returns to request based billing.
#   ALLOW_DIRTY              1 deploys a working tree with uncommitted changes. Default: refuse, so the image
#                            always matches the commit in its tag.
#
# Needs gcloud on PATH, signed in as an account that can run builds and deploy (Owner or Editor), and the
# resources from scripts/gcp-setup.sh and README.md, including the secrets SESSION_SECRET, API_KEY_PEPPER,
# DEMO_PASSWORD, OWNER_ID and OWNER_PASSWORD with access for the runtime service account. Secret values are never read or printed here.
set -euo pipefail

cd "$(dirname "$0")/.."

PROJECT_ID="${PROJECT_ID:-answer-engine-demo}"
REGION="${REGION:-us-central1}"
SERVICE="answer-engine"
REPO="answer-engine"
SA_EMAIL="answer-engine-run@${PROJECT_ID}.iam.gserviceaccount.com"
BUCKET="${PROJECT_ID}-sources"
# OWNER_ID and OWNER_PASSWORD turn on the owner sign in and the owner only Visitors screen.
SECRETS=(SESSION_SECRET API_KEY_PEPPER DEMO_PASSWORD OWNER_ID OWNER_PASSWORD)
CPU_ALWAYS_ON="${CPU_ALWAYS_ON:-1}"
PRESENTER_WORKSPACE_IDS="${PRESENTER_WORKSPACE_IDS:-}"

log() { printf '\n==> %s\n' "$*"; }
fail() { echo "$*" >&2; exit 1; }

command -v gcloud >/dev/null || fail "gcloud CLI not found on PATH. Install it or add its bin folder to PATH."
command -v node >/dev/null || fail "node not found on PATH. It reads the version from package.json."
command -v git >/dev/null || fail "git not found on PATH. It names the image after the commit."
command -v curl >/dev/null || fail "curl not found on PATH. It warms up the service after the deploy."

if [[ "${ALLOW_DIRTY:-0}" != "1" && -n "$(git status --porcelain)" ]]; then
  fail "The working tree has uncommitted changes. Commit them first, or set ALLOW_DIRTY=1 to deploy anyway."
fi

PKG_VERSION="$(node -p "require('./package.json').version")"
APP_VERSION="${APP_VERSION:-$PKG_VERSION}"
VERSION="${VERSION:-${PKG_VERSION}_$(git rev-parse --short HEAD)}"
[[ "$VERSION" =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || fail "VERSION '$VERSION' is not a valid image tag."
[[ "$APP_VERSION" =~ ^[A-Za-z0-9_.+]{1,40}$ ]] || fail "APP_VERSION '$APP_VERSION' may hold only letters, digits, dots, plus and underscores."
[[ "$PRESENTER_WORKSPACE_IDS" =~ ^[A-Za-z0-9_,]*$ ]] || fail "PRESENTER_WORKSPACE_IDS may hold only workspace ids separated by commas."
[[ "$CPU_ALWAYS_ON" == "0" || "$CPU_ALWAYS_ON" == "1" ]] || fail "CPU_ALWAYS_ON must be 0 or 1."
IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/app:${VERSION}"

log "Checking project $PROJECT_ID"
gcloud projects describe "$PROJECT_ID" --format='value(projectId)' >/dev/null || fail "Project $PROJECT_ID is not accessible."
gcloud iam service-accounts describe "$SA_EMAIL" --project="$PROJECT_ID" --format='value(email)' >/dev/null \
  || fail "Runtime service account $SA_EMAIL not found. Run scripts/gcp-setup.sh first."
for s in "${SECRETS[@]}"; do
  gcloud secrets describe "$s" --project="$PROJECT_ID" --format='value(name)' >/dev/null \
    || fail "Secret $s not found in Secret Manager. Create it and grant $SA_EMAIL roles/secretmanager.secretAccessor on it."
done

log "Checking Firestore vector indexes"
PROJECT_ID="$PROJECT_ID" bash scripts/check-indexes.sh || fail "Firestore indexes are not ready. See README.md, Google Cloud step 5."

log "Building $IMAGE with Cloud Build"
gcloud builds submit --project="$PROJECT_ID" --tag "$IMAGE" .

# '@' separates the variables, so a comma inside PRESENTER_WORKSPACE_IDS stays part of its value.
ENV_VARS=(
  "GCP_PROJECT_ID=${PROJECT_ID}"
  "GCP_REGION=${REGION}"
  "STORE=firestore"
  "AI=live"
  "GEMINI_MODEL=gemini-3.5-flash"
  "GEMINI_LOCATION=global"
  "EMBED_MODEL=gemini-embedding-001"
  "RANK_MODEL=semantic-ranker-default-004"
  "MODEL_ARMOR_TEMPLATE=answer-engine-default"
  "DLP_TEMPLATE=answer-engine-phi"
  "GROUNDING_ES=api"
  "SOURCES_BUCKET=${BUCKET}"
  "AI_CALLS_PER_WORKSPACE_DAY=600"
  "AI_CALLS_GLOBAL_DAY=6000"
  "PRESENTER_WORKSPACE_IDS=${PRESENTER_WORKSPACE_IDS}"
  "APP_VERSION=${APP_VERSION}"
)
env_arg="^@^$(IFS=@; echo "${ENV_VARS[*]}")"
secret_arg="$(for s in "${SECRETS[@]}"; do printf '%s=%s:latest,' "$s" "$s"; done)"
secret_arg="${secret_arg%,}"
if [[ "$CPU_ALWAYS_ON" == "1" ]]; then cpu_flag="--no-cpu-throttling"; else cpu_flag="--cpu-throttling"; fi

log "Deploying Cloud Run service $SERVICE ($REGION)"
gcloud run deploy "$SERVICE" \
  --project="$PROJECT_ID" \
  --region="$REGION" \
  --image="$IMAGE" \
  --platform=managed \
  --allow-unauthenticated \
  --service-account="$SA_EMAIL" \
  --port=8080 \
  --min-instances=0 \
  --max-instances=2 \
  --cpu=1 \
  --memory=1Gi \
  --concurrency=40 \
  --timeout=300 \
  "$cpu_flag" \
  --cpu-boost \
  --set-env-vars="$env_arg" \
  --set-secrets="$secret_arg" \
  --labels="app=answer-engine,version=$(echo "$VERSION" | tr 'A-Z.+' 'a-z__' | cut -c1-63)"

URL="$(gcloud run services describe "$SERVICE" --project="$PROJECT_ID" --region="$REGION" --format='value(status.url)')"
[[ -n "$URL" ]] || fail "Deployed, but the service URL could not be read."

log "Warming up $URL"
# The first request starts an instance; the sign in page needs no workspace, so it seeds nothing.
status=""
for attempt in 1 2 3 4 5 6; do
  status="$(curl -s -o /dev/null -w '%{http_code}' --max-time 60 "$URL/signin" || true)"
  [[ "$status" == "200" ]] && break
  echo "Attempt $attempt: /signin answered ${status:-no response}. Retrying in 10 seconds."
  sleep 10
done
[[ "$status" == "200" ]] || fail "The service did not answer /signin with 200. Check the logs: gcloud run services logs read $SERVICE --project=$PROJECT_ID --region=$REGION"

log "Deployed"
echo "Service URL: $URL"
echo "Image:       $IMAGE"
echo "Version:     $APP_VERSION"
