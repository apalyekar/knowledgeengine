import { dropBatch, endBatch, reconcileJobs, type JobView, type ServerJob } from "@/lib/studio/ingestJobs";

const steps: JobView["steps"] = [];
const placeholder = (fileName: string, i: number): JobView => ({
  key: `b:${i}`,
  id: "",
  fileName,
  steps,
  status: "pending",
  queued: true,
  batch: "b",
});
const server = (id: string, fileName: string, status: ServerJob["status"]): ServerJob => ({ id, fileName, steps, status });

describe("ingest jobs after a stream ends", () => {
  it("marks unreported files as not started only when the stream ended normally", () => {
    const jobs = [placeholder("a.md", 0), placeholder("b.md", 1)];
    expect(endBatch(jobs, "b").every((j) => j.notStarted && !j.queued)).toBe(true);
    const dropped = dropBatch(jobs, "b");
    expect(dropped.every((j) => j.orphan && j.queued && !j.notStarted)).toBe(true);
  });

  it("binds files the dropped stream never reported to the jobs the server kept running", () => {
    const first: JobView = { ...server("j1", "one.md", "passed"), key: "b:0", batch: "b" };
    const jobs = dropBatch([first, placeholder("two.md", 1), placeholder("three.md", 2)], "b");
    const next = reconcileJobs(jobs, [server("j2", "two.md", "running"), first]);
    expect(next[1]).toMatchObject({ id: "j2", key: "b:1", status: "running", orphan: false, queued: false });
    // Three is still waiting while two runs: no miss is counted.
    expect(next[2]).toMatchObject({ orphan: true, misses: 0 });
  });

  it("matches repeated file names oldest first and never reuses a job already on screen", () => {
    const old: JobView = { ...server("j0", "same.md", "passed"), key: "j0" };
    const jobs = dropBatch([placeholder("same.md", 0), placeholder("same.md", 1), old], "b");
    const next = reconcileJobs(jobs, [server("j3", "same.md", "running"), server("j2", "same.md", "passed"), old]);
    expect(next.map((j) => j.id)).toEqual(["j2", "j3", "j0"]);
  });

  it("shows an orphan as not started after repeated reads find nothing once its batch settled", () => {
    const done: JobView = { ...server("j1", "one.md", "stopped"), key: "b:0", batch: "b" };
    let jobs = dropBatch([done, placeholder("two.md", 1)], "b");
    jobs = reconcileJobs(jobs, [done]);
    expect(jobs[1]).toMatchObject({ orphan: true, misses: 1 });
    jobs = reconcileJobs(jobs, [done]);
    expect(jobs[1]).toMatchObject({ orphan: false, notStarted: true });
  });
});
