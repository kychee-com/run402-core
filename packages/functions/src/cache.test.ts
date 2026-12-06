import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";

mock.module("./config.js", {
  namedExports: {
    config: {
      API_BASE: "https://test.run402.com",
      PROJECT_ID: "prj_test",
      SERVICE_KEY: "sk_test",
    },
  },
});

const { cache, CacheInvalidationHostForbiddenError } = await import("./cache.js");
const { Run402ApiError } = await import("./api-error.js");

interface Sent { url: string; body: Record<string, unknown> }

function gateway(status: number, body: unknown): Sent[] {
  const sent: Sent[] = [];
  mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  });
  return sent;
}

describe("cache.invalidatePrefix", () => {
  beforeEach(() => mock.restoreAll());

  it("sends a prefix without a leading / for the gateway to refuse, as Run402ApiError naming the field", async () => {
    const sent = gateway(400, {
      code: "VALIDATION_FAILED",
      message: "cache.invalidatePrefix: prefix must start with '/'",
      details: { field: "prefix", pattern: "^/" },
      next_actions: [{ type: "edit_request" }],
    });
    await assert.rejects(
      () => cache.invalidatePrefix({ host: "Eagles.Example.com", prefix: "docs" }),
      (err: unknown) => {
        assert.ok(err instanceof Run402ApiError);
        assert.equal(err.status, 400);
        assert.equal(err.code, "VALIDATION_FAILED");
        assert.equal(err.details.field, "prefix");
        assert.deepEqual(err.next_actions, [{ type: "edit_request" }]);
        assert.match(err.message, /^cache\.invalidate\(prefix\) failed \(400\)/);
        return true;
      },
    );
    assert.equal(sent[0]!.url, "https://test.run402.com/cache/v1/invalidate");
    assert.deepEqual(sent[0]!.body, { kind: "prefix", host: "eagles.example.com", prefix: "docs" });
  });

  it("refuses a missing host before any request", async () => {
    const sent = gateway(200, {});
    await assert.rejects(() => cache.invalidatePrefix({ host: "", prefix: "/docs" }), /host is required/);
    assert.equal(sent.length, 0);
  });

  it("relays a foreign host as CacheInvalidationHostForbiddenError with the envelope's details and next_actions", async () => {
    gateway(403, {
      code: "R402_CACHE_INVALIDATION_HOST_FORBIDDEN",
      message: "host other.example.com is not owned by the current project",
      details: { host: "other.example.com" },
      next_actions: [{ type: "edit_request" }],
    });
    await assert.rejects(
      () => cache.invalidatePrefix({ host: "other.example.com", prefix: "/docs" }),
      (err: unknown) => {
        assert.ok(err instanceof CacheInvalidationHostForbiddenError);
        assert.equal(err.code, "R402_CACHE_INVALIDATION_HOST_FORBIDDEN");
        assert.equal(err.host, "other.example.com");
        assert.deepEqual(err.details, { host: "other.example.com" });
        assert.deepEqual(err.next_actions, [{ type: "edit_request" }]);
        return true;
      },
    );
  });
});
