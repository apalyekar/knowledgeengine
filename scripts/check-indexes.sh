#!/usr/bin/env bash
# Read only check that the Firestore vector indexes the app needs exist and are READY (README.md, Google Cloud step 5).
# The paged list queries (orderBy createdAt, no filter) use automatic single field indexes, so none is listed here.
# Usage: [PROJECT_ID=answer-engine-demo] bash scripts/check-indexes.sh
# Exit code 0 when every index is READY, 1 when one is missing or still building, 2 when the check could not run.
# It only lists indexes (`gcloud firestore indexes composite list`) and never creates or changes anything.
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-answer-engine-demo}"

command -v gcloud >/dev/null || { echo "gcloud CLI not found on PATH. Install it or add its bin folder to PATH." >&2; exit 2; }
command -v node >/dev/null || { echo "node not found on PATH. It is used to read the index list." >&2; exit 2; }

if ! listing="$(gcloud firestore indexes composite list --project="$PROJECT_ID" --database='(default)' --format=json)"; then
  echo "Could not list Firestore indexes for project $PROJECT_ID." >&2
  exit 2
fi

# Each required index: collection group, vector field, and the equality prefilter fields in order.
INDEX_LISTING="$listing" node -e '
const required = [
  { group: "units", vector: "published.embedding", prefilter: ["retrievable", "kb", "language"] },
  { group: "units", vector: "draftEmbedding", prefilter: ["kb", "language"] },
  { group: "gaps", vector: "embedding", prefilter: ["kb", "language"] },
];
const DIMENSION = 768;
const indexes = JSON.parse(process.env.INDEX_LISTING || "[]");
const groupOf = (name) => (name.match(/collectionGroups\/([^/]+)\//) || [])[1];
let missing = 0;
for (const r of required) {
  const label = `${r.group}: ${r.vector} (prefilter ${r.prefilter.join(", ")})`;
  const match = indexes.find((ix) => {
    if (groupOf(ix.name) !== r.group || ix.queryScope !== "COLLECTION") return false;
    const fields = (ix.fields || []).filter((f) => f.fieldPath !== "__name__");
    const vector = fields.find((f) => f.vectorConfig);
    const ordered = fields.filter((f) => !f.vectorConfig).map((f) => f.fieldPath);
    return (
      vector && vector.fieldPath === r.vector && Number(vector.vectorConfig.dimension) === DIMENSION &&
      ordered.length === r.prefilter.length && ordered.every((f, i) => f === r.prefilter[i])
    );
  });
  if (!match) {
    console.log(`MISSING   ${label}`);
    missing++;
  } else if (match.state !== "READY") {
    console.log(`${match.state.padEnd(9)} ${label}`);
    missing++;
  } else {
    console.log(`READY     ${label}`);
  }
}
if (missing) {
  console.log(`\n${missing} index(es) not ready. Create missing ones with the commands in README.md, Google Cloud step 5, then wait for READY.`);
  process.exit(1);
}
console.log("\nAll vector indexes are READY.");
'
