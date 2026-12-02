import { z } from "zod";
import { fakeAi } from "@/lib/ai/fakeAi";
import { fakeScriptsEnabled, scriptedResponse, setFakeScript } from "@/lib/ai/fakeScript";

const DEFAULTS = { AI: "fake", STORE: "memory", NODE_ENV: "test", E2E_FAKE_SCRIPTS: "1" } as const;

beforeEach(() => {
  for (const [k, v] of Object.entries(DEFAULTS)) vi.stubEnv(k, v);
  fakeAi.reset();
});
afterEach(() => vi.unstubAllEnvs());

describe("scripted fake AI", () => {
  it("returns a workspace's scripted output when every match string is in the prompt", async () => {
    setFakeScript("w-script-1", [{ match: ["Prompt x.v1", "<question>\nHello\n</question>"], response: { kb: "pharmacy" } }]);
    const schema = z.object({ kb: z.enum(["none", "pharmacy"]) });
    const hit = await fakeAi.generate({ system: "Prompt x.v1", user: "<question>\nHello\n</question>", schema, wsId: "w-script-1" });
    expect(hit.data.kb).toBe("pharmacy");
    const miss = await fakeAi.generate({ system: "Prompt x.v1", user: "<question>\nOther\n</question>", schema, wsId: "w-script-1" });
    expect(miss.data.kb).toBe("none");
    const otherWorkspace = await fakeAi.generate({ system: "Prompt x.v1", user: "<question>\nHello\n</question>", schema, wsId: "w-script-2" });
    expect(otherWorkspace.data.kb).toBe("none");
  });

  it("lets test responders win over a script", async () => {
    setFakeScript("w-script-3", [{ match: ["P"], response: { kb: "pharmacy" } }]);
    fakeAi.respond("P", () => ({ kb: "none" }));
    const r = await fakeAi.generate({ system: "P", user: "", schema: z.object({ kb: z.string() }), wsId: "w-script-3" });
    expect(r.data.kb).toBe("none");
  });

  it("is off without the browser test flag, in a production build, with live AI and with Firestore", () => {
    setFakeScript("w-script-4", [{ match: ["P"], response: { kb: "pharmacy" } }]);
    const req = { system: "P", user: "", wsId: "w-script-4" };
    expect(fakeScriptsEnabled()).toBe(true);
    expect(scriptedResponse(req)).toEqual({ kb: "pharmacy" });
    for (const [key, value] of [["NODE_ENV", "production"], ["AI", "live"], ["STORE", "firestore"], ["E2E_FAKE_SCRIPTS", ""]] as const) {
      vi.stubEnv(key, value);
      expect(fakeScriptsEnabled()).toBe(false);
      expect(scriptedResponse(req)).toBeUndefined();
      vi.stubEnv(key, DEFAULTS[key]);
    }
  });

  it("clears a workspace's script with an empty list", () => {
    setFakeScript("w-script-5", [{ match: ["P"], response: { a: 1 } }]);
    setFakeScript("w-script-5", []);
    expect(scriptedResponse({ system: "P", user: "", wsId: "w-script-5" })).toBeUndefined();
  });
});
