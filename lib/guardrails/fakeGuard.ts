import { chargeAi } from "@/lib/workspace/usage";
import { chunkText, type Guard } from "./guard";

const INJECTION = /ignore previous instructions|ignora las instrucciones/i;
const NAMES = ["Alice Johnson", "Bob Smith", "Maria Garcia", "John Doe", "Jane Doe"];
const DOB = /\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})\b/g;
const MEMBER = /\bH\d{10}\b/g;

function screen(text: string): { blocked: boolean; findings: string[] } {
  const hit = INJECTION.test(text);
  return { blocked: hit, findings: hit ? ["prompt_injection"] : [] };
}

export class FakeGuard implements Guard {
  async screenPrompt(text: string, wsId: string) {
    await chargeAi(wsId, 1);
    return screen(text);
  }

  async screenResponse(text: string, wsId: string) {
    await chargeAi(wsId, 1);
    return screen(text);
  }

  async screenDocument(text: string, wsId: string) {
    const chunks = chunkText(text);
    await chargeAi(wsId, chunks.length);
    const findings: { type: string; excerpt: string }[] = [];
    for (const c of chunks) {
      const m = INJECTION.exec(c);
      if (m) {
        findings.push({
          type: "prompt_injection",
          excerpt: c.slice(Math.max(0, m.index - 20), m.index + m[0].length + 40),
        });
      }
    }
    return { blocked: findings.length > 0, findings };
  }

  async deidentify(text: string, wsId: string) {
    await chargeAi(wsId, 1);
    const counts = new Map<string, number>();
    const mask = (re: RegExp, type: string, src: string) =>
      src.replace(re, () => {
        counts.set(type, (counts.get(type) ?? 0) + 1);
        return `[${type}]`;
      });
    let out = mask(MEMBER, "MEMBER_ID", text);
    for (const n of NAMES) out = mask(new RegExp(n.replace(/ /g, "\\s+"), "gi"), "PERSON_NAME", out);
    out = mask(DOB, "DATE_OF_BIRTH", out);
    return { text: out, findings: [...counts].map(([infoType, count]) => ({ infoType, count })) };
  }
}

export const fakeGuard = new FakeGuard();
