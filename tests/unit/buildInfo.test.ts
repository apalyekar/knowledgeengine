import { readFileSync } from "node:fs";
import path from "node:path";
import { buildLabel, versionLabel } from "@/lib/buildInfo";

describe("footer build label", () => {
  it("shows the region in the cloud and local with the memory store", () => {
    expect(buildLabel({ STORE: "firestore", GCP_REGION: "us-central1", APP_VERSION: "0.2.0" } as unknown as NodeJS.ProcessEnv)).toBe("v0.2.0 · us-central1");
    expect(buildLabel({ STORE: "memory", GCP_REGION: "us-central1", APP_VERSION: "v0.2.0" } as unknown as NodeJS.ProcessEnv)).toBe("v0.2.0 · local");
    expect(versionLabel({ APP_VERSION: "0.2.0" } as unknown as NodeJS.ProcessEnv)).toBe("v0.2.0");
  });

  it("reads the environment at request time in a dynamic hole, not at prerender", () => {
    const footer = readFileSync(path.join(process.cwd(), "components", "shell", "Footer.tsx"), "utf8");
    expect(footer).toMatch(/async function BuildLabel\(\) \{\s*await connection\(\);/);
    expect(footer).toContain("<Suspense fallback={versionLabel()}>");
  });
});
