import { describe, it, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

mock.module("./config.js", {
  namedExports: {
    config: { API_BASE: "https://test.run402.com", PROJECT_ID: "prj_test", SERVICE_KEY: "sk_test" },
  },
});

const { assets } = await import("./assets.js");
const { uploads, Run402UploadError } = await import("./asset-uploads.js");

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

function state(over: Record<string, unknown> = {}) {
  return {
    upload_id: ID, key: "contributed/m1/u/scans.zip", status: "active", mode: "multipart", size_bytes: 20 * 1024 * 1024,
    content_type: "application/zip", visibility: "private", part_size_bytes: 8 * 1024 * 1024, part_count: 3,
    owner: "m1", metadata: null, expires_at: "2026-11-01T00:00:00.000Z", ...over,
  };
}

interface Call { url: string; method: string; headers: Record<string, string>; body: unknown }

function gateway(reply: (c: Call) => { status: number; body: unknown }) {
  const calls: Call[] = [];
  mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
    const c: Call = {
      url, method: String(opts.method), headers: opts.headers as Record<string, string>,
      body: opts.body ? JSON.parse(String(opts.body)) : undefined,
    };
    calls.push(c);
    const r = reply(c);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } });
  });
  return calls;
}

describe("assets.*Upload primitives", () => {
  beforeEach(() => mock.restoreAll());

  it("createUpload posts snake_case fields with the service key", async () => {
    const calls = gateway(() => ({ status: 201, body: state() }));
    const out = await assets.createUpload("contributed/m1/u/scans.zip", {
      sizeBytes: 20 * 1024 * 1024, contentType: "application/zip", visibility: "private",
      exifPolicy: "strip", metadata: { uploaded_by: "m1" }, owner: "m1", onComplete: { function: "uploads" }, ttlSeconds: 7200,
    });
    assert.equal(out.upload_id, ID);
    assert.equal(calls[0]!.url, "https://test.run402.com/apply/v1/asset-uploads");
    assert.equal(calls[0]!.method, "POST");
    assert.equal(calls[0]!.headers.Authorization, "Bearer sk_test");
    assert.deepEqual(calls[0]!.body, {
      key: "contributed/m1/u/scans.zip", size_bytes: 20971520, content_type: "application/zip", visibility: "private",
      exif_policy: "strip", metadata: { uploaded_by: "m1" }, owner: "m1", on_complete: { function: "uploads" }, ttl_seconds: 7200,
    });
  });

  it("createUpload sends a video declaration in snake_case, and relays the gateway's refusal of one on a file that is not a video", async () => {
    const calls = gateway((c) => {
      const video = (c.body as { content_type?: string }).content_type;
      return String(video).startsWith("video/")
        ? { status: 201, body: state() }
        : { status: 400, body: { code: "VALIDATION_FAILED", message: "video may be declared only for a video/* content_type", details: { field: "video" } } };
    });
    await assets.createUpload("videos/m1/rachel.mov", {
      sizeBytes: 20 * 1024 * 1024, contentType: "video/quicktime", video: { transcript: true, language: "yi", maxCostUsdMicros: 600000 },
    });
    assert.deepEqual((calls[0]!.body as { video: unknown }).video, { transcript: true, language: "yi", max_cost_usd_micros: 600000 });
    await assets.createUpload("albums/page1.mp4", { sizeBytes: 1024, contentType: "video/mp4", video: { stills: true } });
    assert.deepEqual((calls[1]!.body as { video: unknown }).video, { stills: true });
    await assert.rejects(
      assets.createUpload("a.zip", { sizeBytes: 1, contentType: "application/zip", video: { transcript: true } }),
      (err: InstanceType<typeof Run402UploadError>) => err instanceof Run402UploadError && err.status === 400 && err.details?.field === "video",
    );
    assert.equal(calls.length, 3);
  });

  it("refuses locally only the call's own shape: key, options, upload id and the video fields it translates", async () => {
    const calls = gateway(() => ({ status: 201, body: state() }));
    await assert.rejects(assets.createUpload("", { sizeBytes: 1, contentType: "a/b" }), Run402UploadError);
    await assert.rejects(assets.createUpload("k", null as never), /options/);
    await assert.rejects(assets.createUpload("k", { sizeBytes: 1, contentType: "video/mp4", video: null as never }), /video must be/);
    await assert.rejects(assets.createUpload("k", { sizeBytes: 1, contentType: "video/mp4", video: { max_cost_usd_micros: 5 } as never }), /video has no field/);
    await assert.rejects(assets.getUpload("nope"), /uploadId/);
    assert.equal(calls.length, 0);
  });

  it("sends every option rule the gateway judges, and relays its refusal naming the field", async () => {
    const base = { sizeBytes: 1, contentType: "a/b" };
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ sizeBytes: 0 }, "size_bytes"],
      [{ contentType: "zip" }, "content_type"],
      [{ visibility: "secret" }, "visibility"],
      [{ exifPolicy: "drop" }, "exif_policy"],
      [{ sha256: "abc" }, "sha256"],
      [{ immutable: "yes" }, "immutable"],
      [{ owner: "x".repeat(257) }, "owner"],
      [{ onComplete: { function: "../x" } }, "on_complete.function"],
      [{ metadata: "tags" }, "metadata"],
      [{ ttlSeconds: "x" }, "ttl_seconds"],
    ];
    for (const [extra, field] of cases) {
      const calls = gateway(() => ({ status: 400, body: { code: "VALIDATION_FAILED", message: `${field} is invalid`, details: { field } } }));
      await assert.rejects(
        assets.createUpload("k", { ...base, ...extra } as never),
        (err: InstanceType<typeof Run402UploadError>) => err instanceof Run402UploadError && err.status === 400
          && err.code === "VALIDATION_FAILED" && err.details?.field === field,
        `relayed ${JSON.stringify(extra)}`,
      );
      assert.equal(calls.length, 1);
      mock.restoreAll();
    }
    const calls = gateway(() => ({ status: 400, body: { code: "VALIDATION_FAILED", message: "part_numbers must be integers from 1 to 3", details: { field: "part_numbers" } } }));
    await assert.rejects(
      assets.renewUpload(ID, { partNumbers: [0] }),
      (err: InstanceType<typeof Run402UploadError>) => err.details?.field === "part_numbers",
    );
    assert.deepEqual(calls[0]!.body, { part_numbers: [0] });
  });

  it("routes renew, read, complete and abort to their paths", async () => {
    const calls = gateway(() => ({ status: 200, body: state() }));
    await assets.renewUpload(ID, { partNumbers: [2] });
    await assets.getUpload(ID);
    await assets.completeUpload(ID);
    await assets.abortUpload(ID);
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url.replace("https://test.run402.com", "")}`), [
      `POST /apply/v1/asset-uploads/${ID}/urls`,
      `GET /apply/v1/asset-uploads/${ID}`,
      `POST /apply/v1/asset-uploads/${ID}/complete`,
      `DELETE /apply/v1/asset-uploads/${ID}`,
    ]);
    assert.deepEqual(calls[0]!.body, { part_numbers: [2] });
  });

  it("throws Run402UploadError carrying the gateway's code, details and next_actions", async () => {
    gateway(() => ({ status: 403, body: { code: "QUOTA_EXCEEDED", message: "over", details: { storage_limit: "250 MB" }, next_actions: [{ type: "renew_tier" }] } }));
    await assert.rejects(assets.createUpload("k", { sizeBytes: 1, contentType: "a/b" }), (err: InstanceType<typeof Run402UploadError>) => {
      assert.equal(err.status, 403);
      assert.equal(err.code, "QUOTA_EXCEEDED");
      assert.deepEqual(err.details, { storage_limit: "250 MB" });
      assert.equal((err.next_actions as Array<{ type: string }>)[0]!.type, "renew_tier");
      return true;
    });
  });
});

describe("uploads.handler", () => {
  beforeEach(() => {
    mock.restoreAll();
    process.env.RUN402_FUNCTION_NAME = "uploads";
  });

  const handle = (onComplete?: (a: Record<string, unknown>) => void) => uploads.handler({
    identify: (req) => req.headers.get("x-member"),
    authorize: (file, owner) => file.size > 10 * 1024 * 1024 * 1024
      ? { refuse: "Too large" }
      : { key: `contributed/${owner}/u/${file.name}`, visibility: "private", metadata: { uploaded_by: owner } },
    onComplete,
  });

  it("opens an upload for a signed-in member with their owner tag and its own completion run", async () => {
    const calls = gateway(() => ({ status: 201, body: state() }));
    const res = await handle(() => {})(new Request("https://app.example/api/uploads", {
      method: "POST", headers: { "x-member": "m1" }, body: JSON.stringify({ name: "scans.zip", size: 20971520, type: "application/zip" }),
    }));
    assert.equal(res.status, 201);
    const body = await res.json() as Record<string, unknown>;
    assert.equal(body.upload_id, ID);
    assert.equal("owner" in body, false, "the owner tag never reaches the browser");
    assert.deepEqual(calls[0]!.body, {
      key: "contributed/m1/u/scans.zip", size_bytes: 20971520, content_type: "application/zip", visibility: "private",
      metadata: { uploaded_by: "m1" }, owner: "m1", on_complete: { function: "uploads" },
    });
  });

  it("answers 401 without a member and 403 with the refusal", async () => {
    gateway(() => ({ status: 201, body: state() }));
    const anon = await handle()(new Request("https://app.example/api/uploads", { method: "POST", body: "{}" }));
    assert.equal(anon.status, 401);
    const big = await handle()(new Request("https://app.example/api/uploads", {
      method: "POST", headers: { "x-member": "m1" }, body: JSON.stringify({ name: "x", size: 11 * 1024 ** 3, type: "a/b" }),
    }));
    assert.equal(big.status, 403);
    assert.equal(((await big.json()) as { message: string }).message, "Too large");
  });

  it("relays a write pause with the gateway's Retry-After, so the client can wait it out", async () => {
    mock.method(globalThis, "fetch", async () => new Response(JSON.stringify({
      code: "PROJECT_WRITES_PAUSED", message: "paused", details: { retry_after_seconds: 1 },
    }), { status: 503, headers: { "content-type": "application/json", "retry-after": "1" } }));
    const res = await handle()(new Request("https://app.example/api/uploads", {
      method: "POST", headers: { "x-member": "m1" }, body: JSON.stringify({ name: "scans.zip", size: 1, type: "application/zip" }),
    }));
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "1");
    const body = await res.json() as { code: string; details: { retry_after_seconds: number } };
    assert.equal(body.code, "PROJECT_WRITES_PAUSED");
    assert.equal(body.details.retry_after_seconds, 1);
  });

  it("answers 404 when another member touches the upload", async () => {
    gateway(() => ({ status: 200, body: state({ owner: "m1" }) }));
    const res = await handle()(new Request(`https://app.example/api/uploads/${ID}`, { headers: { "x-member": "m2" } }));
    assert.equal(res.status, 404);
  });

  it("serves read, renew, complete (202 while verifying) and abort for the owner", async () => {
    const calls = gateway((c) => {
      if (c.url.endsWith("/complete")) return { status: 202, body: state({ status: "verifying" }) };
      return { status: 200, body: state() };
    });
    const h = handle();
    const hdr = { "x-member": "m1" };
    assert.equal((await h(new Request(`https://app.example/api/uploads/${ID}`, { headers: hdr }))).status, 200);
    assert.equal((await h(new Request(`https://app.example/api/uploads/${ID}/urls`, { method: "POST", headers: hdr, body: JSON.stringify({ part_numbers: [3] }) }))).status, 200);
    assert.equal((await h(new Request(`https://app.example/api/uploads/${ID}/complete`, { method: "POST", headers: hdr }))).status, 202);
    assert.equal((await h(new Request(`https://app.example/api/uploads/${ID}`, { method: "DELETE", headers: hdr }))).status, 200);
    const renew = calls.find((c) => c.url.endsWith("/urls"));
    assert.deepEqual(renew!.body, { part_numbers: [3] });
  });

  it("calls onComplete once, from the completion run, with the stored asset", async () => {
    gateway(() => ({ status: 200, body: state({ status: "completed", asset: { key: "contributed/m1/u/scans.zip", sha256: "ab" } }) }));
    const got: Array<Record<string, unknown>> = [];
    const envelope = {
      trigger: "function_run", run_id: "fnrun_1", generation: 1, event_type: "asset_upload.completed",
      idempotency_key: `asset_upload:${ID}`, run_at: "2026-10-31T00:00:00.000Z",
      attempt: { attempt_id: "fnatt_1", number: 1, max: 5 }, source: { type: "asset_upload", upload_id: ID },
      payload: { upload_id: ID, key: "contributed/m1/u/scans.zip", status: "completed" },
    };
    const res = await handle((a) => { got.push(a); })(new Request("https://app.example/api/uploads", {
      method: "POST", headers: { "x-run402-trigger": "function_run" }, body: JSON.stringify(envelope),
    }));
    assert.equal(res.status, 200);
    assert.deepEqual(got, [{ key: "contributed/m1/u/scans.zip", sha256: "ab" }]);
  });

  function videoRun(status: "completed" | "failed", error?: { code: string; message: string }) {
    return {
      trigger: "function_run", run_id: "fnrun_2", generation: 1, event_type: `asset_video.${status}`,
      idempotency_key: `asset_video:${ID}`, run_at: "2026-11-02T00:00:00.000Z",
      attempt: { attempt_id: "fnatt_2", number: 1, max: 5 }, source: { type: "asset_upload", upload_id: ID },
      payload: { upload_id: ID, key: "videos/m1/rachel.mov", status, job_id: "job_1", ...(error ? { error } : {}) },
    };
  }

  const videoHandler = (got: unknown[]) => uploads.handler({
    identify: () => "m1",
    authorize: () => ({ key: "k" }),
    onComplete: () => { got.push("onComplete"); },
    onVideo: (asset) => { got.push({ onVideo: asset }); },
    onVideoFailed: (_upload, error) => { got.push({ onVideoFailed: error }); },
  });

  it("calls onVideo, from the asset_video.completed run, with the asset carrying video", async () => {
    const video = { spec_version: "v1", duration_seconds: 1361, width: 768, height: 576 };
    gateway(() => ({ status: 200, body: state({ status: "completed", asset: { key: "videos/m1/rachel.mov", video } }) }));
    const got: unknown[] = [];
    const res = await videoHandler(got)(new Request("https://app.example/api/uploads", {
      method: "POST", headers: { "x-run402-trigger": "function_run" }, body: JSON.stringify(videoRun("completed")),
    }));
    assert.equal(res.status, 200);
    assert.deepEqual(got, [{ onVideo: { key: "videos/m1/rachel.mov", video } }]);
  });

  it("calls onVideoFailed, not silence, when a completed run's read says the key has gone", async () => {
    const error = { code: "ASSET_DELETED", message: "The key is gone" };
    gateway(() => ({ status: 200, body: state({ status: "completed", asset: { key: "videos/m1/rachel.mov" }, video: { transcript: false, language: null, max_cost_usd_micros: null, status: "failed", job_id: "job_1", error } }) }));
    const got: unknown[] = [];
    await videoHandler(got)(new Request("https://app.example/api/uploads", {
      method: "POST", headers: { "x-run402-trigger": "function_run" }, body: JSON.stringify(videoRun("completed")),
    }));
    assert.deepEqual(got, [{ onVideoFailed: error }]);
  });

  it("refuses a video field it does not know, so a wire-spelled cap is never dropped", async () => {
    gateway(() => ({ status: 200, body: state({}) }));
    await assert.rejects(
      assets.createUpload("videos/a.mov", { sizeBytes: 1024, contentType: "video/quicktime", video: { max_cost_usd_micros: 5 } as never }),
      /video has no field max_cost_usd_micros/,
    );
  });

  it("calls onVideoFailed with the run's code and message", async () => {
    gateway(() => ({ status: 200, body: state({ status: "completed", asset: { key: "videos/m1/rachel.mov" } }) }));
    const got: unknown[] = [];
    await videoHandler(got)(new Request("https://app.example/api/uploads", {
      method: "POST", headers: { "x-run402-trigger": "function_run" },
      body: JSON.stringify(videoRun("failed", { code: "VIDEO_TOO_LONG", message: "3 h max" })),
    }));
    assert.deepEqual(got, [{ onVideoFailed: { code: "VIDEO_TOO_LONG", message: "3 h max" } }]);
  });
});
