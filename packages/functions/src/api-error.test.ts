import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Run402ApiError, apiErrorFromResponse } from "./api-error.js";

describe("Run402ApiError", () => {
  it("carries the envelope's status, code, details and next_actions", async () => {
    const res = new Response(
      JSON.stringify({ error: "x", message: "ttl_seconds must be at least 60", code: "VALIDATION_FAILED", details: { field: "ttl_seconds", min: 60, max: 604800 }, next_actions: [{ type: "edit_request", why: "Fix `ttl_seconds`: …" }] }),
      { status: 400, headers: { "content-type": "application/json" } },
    );
    const err = await apiErrorFromResponse(res, "Asset sign failed");
    assert.ok(err instanceof Run402ApiError);
    assert.ok(err instanceof Error);
    assert.equal(err.status, 400);
    assert.equal(err.code, "VALIDATION_FAILED");
    assert.deepEqual(err.details, { field: "ttl_seconds", min: 60, max: 604800 });
    assert.equal(err.next_actions.length, 1);
    assert.equal(err.message, "Asset sign failed (400): VALIDATION_FAILED: ttl_seconds must be at least 60");
  });

  it("a non-JSON body gives code null and empty details", async () => {
    const err = await apiErrorFromResponse(new Response("upstream down", { status: 502 }), "Asset put failed");
    assert.equal(err.code, null);
    assert.deepEqual(err.details, {});
    assert.deepEqual(err.next_actions, []);
    assert.equal(err.body, "upstream down");
    assert.equal(err.message, "Asset put failed (502): upstream down");
  });

  it("an empty body still names the status", async () => {
    const err = await apiErrorFromResponse(new Response("", { status: 404 }), "Asset delete failed");
    assert.match(err.message, /^Asset delete failed \(404\)/);
  });
});
