# Knowledge Engine

A working prototype for a Medicare Advantage contact center. It turns messy source documents into governed knowledge pieces and gives every channel the same approved, cited answer: author once, serve everywhere.

**Live demo:** https://answer-engine-xfffap2bfa-uc.a.run.app (the demo password was shared with the submission)

## What it does

1. **Ingest.** Upload a document (Markdown or PDF). Personal details are scrubbed, then it is split into knowledge pieces of three types: articles, guided tasks and verbatim scripts, each in English and Spanish.
2. **Check.** Seven automatic readiness checks run on every piece: source of record, duplicates, completeness, classification, personal data, English and Spanish parity, and review date. Anything that fails goes to a person.
3. **Govern.** Maker checker approval: two different people approve every piece, and Legal and Clinical approve sensitive content. Every change is versioned with a full history. Pieces carry review dates and go offline when they expire.
4. **Answer.** Hybrid retrieval (keyword BM25 plus vector search, fused with reciprocal rank fusion, then reranked, with knowledge graph links) feeds one grounded answer with citations, or a clear "I don't know".
5. **Stay safe.** Every question gets a risk tier from R0 to R4. Urgent, clinical and account specific questions go to a person instead of an AI answer.
6. **Stay current.** When a source document changes, affected pieces are flagged and updates are drafted for review. Unanswered questions are logged as content gaps.

The same answer service powers three channels: an advocate guidance view, a member chat and a versioned Answer API (`/api/v1`).

## Try it

Sign in on the live demo with the demo password and pick a persona:

| Persona | Username | What to try |
|---|---|---|
| Priya Shah, Knowledge author | `priya.author` | Upload a document from `samples/` and watch the pieces form |
| Marcus Reed, Reviewer | `marcus.reviewer` | Approve or send back pieces in Approvals |
| Dana Ortiz, Legal | `dana.legal` | Approve scripts that need Legal |
| Dr. Lena Park, Clinical | `lena.clinical` | Approve clinical content |
| Sam Patel, Advocate | `sam.advocate` | Ask a question and open "Why this answer" |
| Alex Kim, Member | `alex.member` | Use the member chat, in English or Spanish |
| Jordan Wu, Admin | `jordan.admin` | Overview, traces, handoffs, gaps, settings |

Each browser gets its own workspace with sample content, so nothing you do affects other visitors. `samples/README.md` describes the sample documents and a step by step walkthrough.

## Install and run locally

This runs the full app on your machine with no Google Cloud account. Data is kept in memory and AI calls return fixed responses, so every screen works but answers are canned.

**You need:** Node.js 22 or later and Git.

```bash
git clone https://github.com/apalyekar/knowledgeengine.git
cd knowledgeengine
npm install
STORE=memory AI=fake npm run dev
```

Open http://localhost:3000 and pick any persona. No password is needed in development. On Windows PowerShell, set the variables first: `$env:STORE="memory"; $env:AI="fake"; npm run dev`.

To run locally against real Google services instead, finish the Google Cloud steps below, run `gcloud auth application-default login`, copy `.env.example` to `.env.local`, fill in your project values and set `AI=live`.

## Install on Google Cloud

This creates your own copy of the live deployment. Allow about 30 minutes.

**You need:** a Google Cloud billing account, the `gcloud` CLI, Node.js 22 or later, and `openssl`. Replace `my-project-id` below with a globally unique project id.

**1. Sign in**

```bash
gcloud auth login
gcloud auth application-default login
```

**2. Create the project**

```bash
export PROJECT_ID=my-project-id
gcloud projects create "$PROJECT_ID"
gcloud config set project "$PROJECT_ID"
```

**3. Create the base resources**

```bash
BILLING_ACCOUNT=<your billing account id> bash scripts/gcp-setup.sh
```

Find your billing account id with `gcloud billing accounts list`. The script is safe to run again. It links billing, enables the APIs, and creates the Firestore database, the documents bucket, the container registry, the runtime service account `answer-engine-run`, the secrets `SESSION_SECRET` and `API_KEY_PEPPER`, and a small budget with alerts.

**4. Add the remaining secrets**

```bash
printf '%s' "<choose a demo password>" | gcloud secrets create DEMO_PASSWORD --data-file=-
printf '%s' "<owner username>" | gcloud secrets create OWNER_ID --data-file=-
printf '%s' "<owner password>" | gcloud secrets create OWNER_PASSWORD --data-file=-
for s in DEMO_PASSWORD OWNER_ID OWNER_PASSWORD; do
  gcloud secrets add-iam-policy-binding "$s" \
    --member="serviceAccount:answer-engine-run@$PROJECT_ID.iam.gserviceaccount.com" \
    --role=roles/secretmanager.secretAccessor
done
```

`DEMO_PASSWORD` is the shared password every visitor types to sign in. `OWNER_ID` and `OWNER_PASSWORD` set up an administrator sign in with every permission; the owner username must not match a demo username such as `jordan.admin`.

**5. Create the Firestore indexes and retention policy**

```bash
gcloud firestore indexes composite create --collection-group=units --query-scope=COLLECTION \
  --field-config=order=ASCENDING,field-path=retrievable \
  --field-config=order=ASCENDING,field-path=kb \
  --field-config=order=ASCENDING,field-path=language \
  --field-config='field-path=published.embedding,vector-config={"dimension":"768","flat":"{}"}'

gcloud firestore indexes composite create --collection-group=units --query-scope=COLLECTION \
  --field-config=order=ASCENDING,field-path=kb \
  --field-config=order=ASCENDING,field-path=language \
  --field-config='field-path=draftEmbedding,vector-config={"dimension":"768","flat":"{}"}'

gcloud firestore indexes composite create --collection-group=gaps --query-scope=COLLECTION \
  --field-config=order=ASCENDING,field-path=kb \
  --field-config=order=ASCENDING,field-path=language \
  --field-config='field-path=embedding,vector-config={"dimension":"768","flat":"{}"}'

gcloud firestore fields ttls update expireAt --collection-group=visitorSessions --enable-ttl

bash scripts/check-indexes.sh   # repeat until every index shows READY
```

**6. Create the Model Armor template**

```bash
gcloud config set api_endpoint_overrides/modelarmor "https://modelarmor.us-central1.rep.googleapis.com/"
gcloud model-armor templates create answer-engine-default --location=us-central1 \
  --rai-settings-filters='[{"filterType":"HATE_SPEECH","confidenceLevel":"MEDIUM_AND_ABOVE"},{"filterType":"HARASSMENT","confidenceLevel":"MEDIUM_AND_ABOVE"},{"filterType":"SEXUALLY_EXPLICIT","confidenceLevel":"MEDIUM_AND_ABOVE"},{"filterType":"DANGEROUS","confidenceLevel":"MEDIUM_AND_ABOVE"}]' \
  --pi-and-jailbreak-filter-settings-enforcement=enabled \
  --pi-and-jailbreak-filter-settings-confidence-level=medium-and-above \
  --malicious-uri-filter-settings-enforcement=enabled \
  --basic-config-filter-enforcement=enabled
gcloud config unset api_endpoint_overrides/modelarmor
```

If your gcloud version rejects a flag, create it in the console instead (Security, Model Armor, Create template) with the same name, region `us-central1`, and those filters turned on.

**7. Create the personal data template**

```bash
curl -s -X POST \
  -H "Authorization: Bearer $(gcloud auth print-access-token)" \
  -H "x-goog-user-project: $PROJECT_ID" \
  -H "Content-Type: application/json" \
  "https://dlp.googleapis.com/v2/projects/$PROJECT_ID/locations/us-central1/inspectTemplates" \
  -d '{"templateId":"answer-engine-phi","inspectTemplate":{"displayName":"Knowledge Engine PHI","inspectConfig":{
    "infoTypes":[{"name":"PERSON_NAME"},{"name":"PHONE_NUMBER"},{"name":"EMAIL_ADDRESS"},{"name":"DATE_OF_BIRTH"},
      {"name":"US_SOCIAL_SECURITY_NUMBER"},{"name":"STREET_ADDRESS"},{"name":"MEDICAL_RECORD_NUMBER"}],
    "customInfoTypes":[{"infoType":{"name":"MEMBER_ID"},"regex":{"pattern":"H[0-9]{10}"},"likelihood":"VERY_LIKELY"}],
    "minLikelihood":"POSSIBLE"}}}'
```

**8. Deploy**

```bash
PROJECT_ID=$PROJECT_ID bash scripts/deploy.sh
```

The script checks the indexes and secrets, builds the container with Cloud Build and deploys the Cloud Run service `answer-engine`. It prints the service URL when done. The first request after an idle period takes a few seconds while an instance starts.

## Architecture

One Next.js application on one Google Cloud Run service. Domain logic lives in `lib/` behind small interfaces (store, AI, guard), so it runs against Google Cloud in production and against in memory fakes in tests.

| Concern | Service |
|---|---|
| Hosting | Cloud Run (scales to zero) |
| Data and vector search | Firestore |
| Uploaded documents | Cloud Storage |
| Generation | Gemini on Vertex AI |
| Embeddings | Gemini embeddings |
| Reranking | Vertex AI ranking API |
| Grounding check | Vertex AI Search check grounding API |
| Prompt and response screening | Model Armor |
| Personal data scrubbing | Sensitive Data Protection (DLP) |
| Secrets | Secret Manager |
| Traces | Cloud Trace |

The full product and technical specification is in [docs/specs/2026-11-30-answer-engine-design.md](docs/specs/2026-11-30-answer-engine-design.md).

## Repository map

| Path | Contents |
|---|---|
| `app/` | Screens and API routes (Next.js App Router) |
| `components/` | Shared interface components |
| `lib/` | Domain logic: ingest, checks, governance, retrieval, answers, risk, drift, auth |
| `seed/` | Starting content for each workspace, the golden question set (`seed/golden.json`), risk policy and thresholds |
| `samples/` | Made up documents to upload, each with a version 1 and a changed version 2 |
| `scripts/` | Google Cloud setup, deploy, seed generation and checks |
| `tests/` | Unit tests (Vitest) and end to end tests (Playwright) |

## Tests

```bash
npm test            # unit tests
npm run test:e2e    # end to end tests (starts its own server with fakes)
npm run typecheck
npm run lint
npm run lint:copy   # checks user facing copy rules
```

Before the first end to end run, install the browser once with `npx playwright install chromium`.

## Notes

All documents, members, figures and policies in this repository are made up for the prototype. Secrets are read from Secret Manager at runtime and are never stored in the repository.
