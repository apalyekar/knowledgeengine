import { chargeAi } from "@/lib/workspace/usage";
import { UpstreamError } from "@/lib/ai/errors";
import { adcTransport, callUpstream, projectId, type Json, type Transport, type VertexOptions } from "@/lib/ai/vertexAi";
import { DEID_CHUNK, chunkText, splitOnBoundary, type Guard } from "./guard";

type ArmorResponse = {
  sanitizationResult?: {
    filterMatchState?: string;
    invocationResult?: string;
    filterResults?: Record<string, unknown>;
  };
};

/** Names of the filters that matched, e.g. `pi_and_jailbreak`. */
function matchedFilters(res: ArmorResponse): string[] {
  // Fail closed: a missing or partly skipped result must never read as clean.
  const sr = res?.sanitizationResult;
  if (!sr) throw new UpstreamError("Model Armor returned no sanitization result.");
  if (sr.invocationResult && sr.invocationResult !== "SUCCESS") {
    throw new UpstreamError(`Model Armor did not complete (${String(sr.invocationResult).slice(0, 40)}).`);
  }
  const results = sr.filterResults ?? {};
  const checkState = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === "executionState" && v !== "EXECUTION_SUCCESS") {
        throw new UpstreamError(`Model Armor filter did not run (${String(v).slice(0, 40)}).`);
      }
      checkState(v);
    }
  };
  checkState(results);
  const hits: string[] = [];
  const isMatch = (node: unknown): boolean => {
    if (!node || typeof node !== "object") return false;
    return Object.entries(node as Record<string, unknown>).some(
      ([k, v]) => (k === "matchState" && v === "MATCH_FOUND") || isMatch(v),
    );
  };
  for (const [name, v] of Object.entries(results)) {
    if (!isMatch(v)) continue;
    // Responsible AI findings name their filter type (rai.dangerous, rai.harassment, ...), so the answer flow can
    // tell possible self harm from prompt injection. An unknown type stays plain "rai".
    const types = name === "rai" ? raiTypes(v) : [];
    if (types.length) hits.push(...types.map((t) => `rai.${t}`));
    else hits.push(name);
  }
  if (!hits.length && res.sanitizationResult?.filterMatchState === "MATCH_FOUND") hits.push("unspecified");
  return hits;
}

/** Matched responsible AI filter types, lower case, from `raiFilterResult.raiFilterTypeResults`. */
function raiTypes(node: unknown): string[] {
  const types = (node as { raiFilterResult?: { raiFilterTypeResults?: Record<string, { matchState?: string }> } })?.raiFilterResult
    ?.raiFilterTypeResults;
  if (!types || typeof types !== "object") return [];
  return Object.entries(types)
    .filter(([, r]) => r?.matchState === "MATCH_FOUND")
    .map(([t]) => t.toLowerCase());
}

export class GcpGuard implements Guard {
  private readonly project: string;
  private readonly transport: Transport;
  private readonly timeoutMs?: number;

  constructor(opts: VertexOptions = {}) {
    this.project = opts.project ?? projectId();
    this.transport = opts.transport ?? adcTransport(this.project);
    this.timeoutMs = opts.timeoutMs;
  }

  private call(url: string, body: unknown): Promise<Json> {
    return callUpstream(this.transport, url, body, this.timeoutMs);
  }

  private armorUrl(method: "sanitizeUserPrompt" | "sanitizeModelResponse"): string {
    const region = process.env.GCP_REGION || "us-central1";
    const template = process.env.MODEL_ARMOR_TEMPLATE || "answer-engine-default";
    return `https://modelarmor.${region}.rep.googleapis.com/v1/projects/${this.project}/locations/${region}/templates/${template}:${method}`;
  }

  async screenPrompt(text: string, wsId: string) {
    await chargeAi(wsId, 1);
    const findings = matchedFilters(await this.call(this.armorUrl("sanitizeUserPrompt"), { userPromptData: { text } }));
    return { blocked: findings.length > 0, findings };
  }

  async screenResponse(text: string, wsId: string) {
    await chargeAi(wsId, 1);
    const findings = matchedFilters(
      await this.call(this.armorUrl("sanitizeModelResponse"), { modelResponseData: { text } }),
    );
    return { blocked: findings.length > 0, findings };
  }

  async screenDocument(text: string, wsId: string) {
    const chunks = chunkText(text);
    await chargeAi(wsId, chunks.length);
    const findings: { type: string; excerpt: string }[] = [];
    for (const chunk of chunks) {
      const res = await this.call(this.armorUrl("sanitizeUserPrompt"), { userPromptData: { text: chunk } });
      for (const type of matchedFilters(res)) findings.push({ type, excerpt: chunk.slice(0, 120) });
    }
    return { blocked: findings.length > 0, findings };
  }

  async deidentify(text: string, wsId: string) {
    const parts = splitOnBoundary(text, DEID_CHUNK);
    await chargeAi(wsId, parts.length);
    const region = process.env.GCP_REGION || "us-central1";
    const template = process.env.DLP_TEMPLATE || "answer-engine-phi";
    const url = `https://dlp.googleapis.com/v2/projects/${this.project}/locations/${region}/content:deidentify`;
    const counts = new Map<string, number>();
    let joined = "";
    for (const part of parts) {
      const res = await this.call(url, {
        inspectTemplateName: `projects/${this.project}/locations/${region}/inspectTemplates/${template}`,
        deidentifyConfig: {
          infoTypeTransformations: {
            transformations: [{ primitiveTransformation: { replaceWithInfoTypeConfig: {} } }],
          },
        },
        item: { value: part },
      });
      const out = res?.item?.value;
      if (typeof out !== "string") throw new UpstreamError("De-identification returned no text.");
      joined += out;
      const summaries: { infoType?: { name?: string }; results?: { count?: string | number }[] }[] =
        res?.overview?.transformationSummaries ?? [];
      for (const s of summaries) {
        const name = s.infoType?.name ?? "UNKNOWN";
        const n = (s.results ?? []).reduce((a, r) => a + Number(r.count ?? 0), 0);
        counts.set(name, (counts.get(name) ?? 0) + n);
      }
    }
    return { text: joined, findings: [...counts].map(([infoType, count]) => ({ infoType, count })) };
  }
}
