// A function reads and cancels its project's function runs and managed jobs
// (specs/run402/durable-function-requests-client-surface.md, specs/run402/managed-jobs.md).
import { describe, it, mock, afterEach } from "node:test";
import assert from "node:assert/strict";

mock.module("./config.js", {
  namedExports: { config: { API_BASE: "https://test.run402.com", PROJECT_ID: "prj_test", SERVICE_KEY: "sk_test" } },
});

const { functions, jobs, Run402FunctionRunPlatformError, Run402ApiError } = await import("./index.js");

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
let calls: Array<{ url: string; method: string; auth: string | undefined }> = [];
function gateway(reply: (url: string, method: string) => Response) {
  calls = [];
  mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method, auth: (init.headers as Record<string, string> | undefined)?.Authorization });
    return reply(url, method);
  });
}
afterEach(() => mock.restoreAll());

const handle = { run_id: "fnrun 1", function_name: "worker", status: "queued", terminal: false };

describe("functions.runs.get and cancel", () => {
  it("reads a run with the project's key, outside any function context", async () => {
    gateway(() => json(handle));
    const run = await functions.runs.get("fnrun 1");
    assert.deepEqual(calls, [{ url: "https://test.run402.com/functions/v1/runs/fnrun%201", method: "GET", auth: "Bearer sk_test" }]);
    assert.equal(run.terminal, false);
    assert.equal(run.function_name, "worker");
  });

  it("cancels a run and returns its handle", async () => {
    gateway(() => json({ ...handle, status: "cancelled", terminal: true }));
    const run = await functions.runs.cancel("fnrun 1");
    assert.deepEqual(calls, [{ url: "https://test.run402.com/functions/v1/runs/fnrun%201/cancel", method: "POST", auth: "Bearer sk_test" }]);
    assert.equal(run.status, "cancelled");
  });

  it("throws a refused read with its status and code, never reading it as a state", async () => {
    gateway(() => json({ code: "SERVICE_UNAVAILABLE", message: "try again" }, 503));
    await assert.rejects(functions.runs.get("fnrun_1"), (err: unknown) => {
      assert.ok(err instanceof Run402FunctionRunPlatformError);
      assert.equal(err.status, 503);
      assert.equal(err.code, "SERVICE_UNAVAILABLE");
      return true;
    });
  });
});

describe("jobs.get and cancel", () => {
  const job = { job_id: "job 1", job_type: "video", status: "running", created_at: "2026-12-18T00:00:00Z" };

  it("reads a job at its successor path", async () => {
    gateway(() => json(job));
    assert.equal((await jobs.get("job 1")).status, "running");
    assert.deepEqual(calls, [{ url: "https://test.run402.com/jobs/v1/job%201", method: "GET", auth: "Bearer sk_test" }]);
  });

  it("cancels a job and returns it", async () => {
    gateway(() => json({ ...job, status: "cancelled" }));
    assert.equal((await jobs.cancel("job 1")).status, "cancelled");
    assert.deepEqual(calls, [{ url: "https://test.run402.com/jobs/v1/job%201", method: "DELETE", auth: "Bearer sk_test" }]);
  });

  it("throws a refusal as Run402ApiError with the gateway's envelope", async () => {
    gateway(() => json({ code: "RATE_LIMITED", message: "slow down", next_actions: [{ type: "retry_after" }] }, 429));
    await assert.rejects(jobs.cancel("job_1"), (err: unknown) => {
      assert.ok(err instanceof Run402ApiError);
      assert.equal(err.status, 429);
      assert.equal(err.code, "RATE_LIMITED");
      assert.equal(err.next_actions.length, 1);
      return true;
    });
  });
});
