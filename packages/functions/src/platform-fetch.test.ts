import { describe, it, mock, afterEach } from "node:test";
import assert from "node:assert/strict";

const { platformFetch, Run402CallTimeoutError } = await import("./platform-fetch.js");
const { runWithContext } = await import("./runtime-context.js");

function inRequest<T>(deadlineAt: number | null, fn: () => Promise<T>): Promise<T> {
  return runWithContext(
    {
      requestId: "req_test",
      projectId: "prj_test",
      releaseId: "rel_test",
      locale: null,
      defaultLocale: null,
      host: "test.run402.com",
      request: { method: "GET", url: "/", headers: {} },
      actor: null,
      deadlineAt,
    },
    fn,
  ) as Promise<T>;
}

/** A fetch that never answers until its signal aborts. */
function hangingFetch(calls: { count: number }) {
  return (_url: string | URL, init?: RequestInit) => {
    calls.count++;
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  };
}

describe("platformFetch (functions-call-deadline)", () => {
  afterEach(() => mock.restoreAll());

  it("is plain fetch outside a request and with no stall time", async () => {
    let sawSignal: AbortSignal | undefined | null = null;
    mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
      sawSignal = init?.signal;
      return new Response("ok");
    });
    const res = await platformFetch("https://api.test/x", { method: "GET" });
    assert.equal(await res.text(), "ok");
    assert.equal(sawSignal, undefined);
  });

  it("gives up one second before the function's deadline and names the call", async () => {
    const calls = { count: 0 };
    mock.method(globalThis, "fetch", hangingFetch(calls));
    const err = await inRequest(Date.now() + 1_150, () =>
      platformFetch("https://api.test/projects/v1/prj_test/sql", { method: "POST" }).then(
        () => assert.fail("expected a timeout"),
        (e: unknown) => e,
      ),
    );
    assert.ok(err instanceof Run402CallTimeoutError);
    assert.equal(err.code, "R402_CALL_TIMEOUT");
    assert.equal(err.call, "POST /projects/v1/prj_test/sql");
    assert.equal(err.reason, "deadline");
    assert.equal(err.attempts, 1);
    assert.ok(err.waited_ms >= 100 && err.waited_ms < 1_000, `waited ${err.waited_ms}`);
    assert.match(err.message, /POST \/projects\/v1\/prj_test\/sql had no answer after \d+ ms \(1 attempt\)/);
    assert.equal(calls.count, 1);
  });

  it("sends a call marked safe to repeat once more after a stall, and returns the second answer", async () => {
    let count = 0;
    mock.method(globalThis, "fetch", (_url: string, init?: RequestInit) => {
      count++;
      if (count === 1) return hangingFetch({ count: 0 })(_url, init);
      return Promise.resolve(new Response("second"));
    });
    const res = await inRequest(Date.now() + 10_000, () =>
      platformFetch("https://api.test/projects/v1/prj_test/sql", { method: "POST" }, { stallMs: 50 }),
    );
    assert.equal(await res.text(), "second");
    assert.equal(count, 2);
  });

  it("sends a stalled read at most twice, then names the stall", async () => {
    const calls = { count: 0 };
    mock.method(globalThis, "fetch", hangingFetch(calls));
    const err = await inRequest(Date.now() + 3_300, () =>
      platformFetch("https://api.test/q", { method: "POST" }, { stallMs: 50 }).then(
        () => assert.fail("expected a timeout"),
        (e: unknown) => e,
      ),
    );
    assert.ok(err instanceof Run402CallTimeoutError);
    assert.equal(err.attempts, 2);
    assert.equal(err.reason, "deadline");
    assert.equal(calls.count, 2);
  });

  it("never sends again when too little time is left", async () => {
    const calls = { count: 0 };
    mock.method(globalThis, "fetch", hangingFetch(calls));
    const err = await inRequest(Date.now() + 2_500, () =>
      platformFetch("https://api.test/q", { method: "POST" }, { stallMs: 1_000 }).then(
        () => assert.fail("expected a timeout"),
        (e: unknown) => e,
      ),
    );
    assert.ok(err instanceof Run402CallTimeoutError);
    assert.equal(err.attempts, 1);
    assert.equal(err.reason, "stall");
    assert.equal(calls.count, 1);
  });

  it("never sends a call that is not marked safe to repeat twice", async () => {
    const calls = { count: 0 };
    mock.method(globalThis, "fetch", hangingFetch(calls));
    await inRequest(Date.now() + 1_100, () =>
      platformFetch("https://api.test/q", { method: "POST" }).catch(() => undefined),
    );
    assert.equal(calls.count, 1);
  });

  it("passes the caller's own abort through untouched", async () => {
    mock.method(globalThis, "fetch", hangingFetch({ count: 0 }));
    const own = new AbortController();
    const pending = inRequest(Date.now() + 10_000, () =>
      platformFetch("https://api.test/q", { method: "GET", signal: own.signal }, { stallMs: 5_000 }),
    );
    own.abort();
    await assert.rejects(pending, (e: unknown) => e instanceof DOMException && e.name === "AbortError");
  });
});
