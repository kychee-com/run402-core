import { describe, it, mock, beforeEach } from "node:test";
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

const { assets } = await import("./assets.js");
const { Run402ApiError } = await import("./api-error.js");

/** Answer every fetch with the gateway's 400 naming `field`; returns what was sent. */
function refuse(field: string, code = "VALIDATION_FAILED", extra: Record<string, unknown> = {}) {
  const sent: Array<{ url: string; init: RequestInit }> = [];
  mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(
      JSON.stringify({ code, message: `${field} is invalid`, details: { field, ...extra }, next_actions: [{ type: "edit_request" }] }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
  });
  return sent;
}

/** A rejection that is the gateway's 400 for `field`, as Run402ApiError. */
function gatewayRefused(label: string, field: string, code = "VALIDATION_FAILED") {
  return (err: unknown) => {
    assert.ok(err instanceof Run402ApiError, String(err));
    assert.equal(err.status, 400);
    assert.equal(err.code, code);
    assert.equal(err.details.field, field);
    assert.deepEqual(err.next_actions, [{ type: "edit_request" }]);
    assert.ok(err.message.startsWith(`${label} (400): `), err.message);
    return true;
  };
}

const STUB_REF = {
  key: "images/avatar.png",
  sha256: "abc123",
  size_bytes: 4,
  content_type: "image/png",
  visibility: "public",
  immutable: true,
  url: "https://cdn.run402.com/images/avatar.png",
  immutable_url: "https://cdn.run402.com/images/avatar.png@abc123",
  cdn_url: null,
  cdn_immutable_url: null,
  sri: null,
  etag: "abc123",
  content_digest: "sha256-abc123",
};

describe("assets.put — gateway path and auth", () => {
  let capturedUrl = "";
  let capturedOpts: RequestInit = {};

  beforeEach(() => {
    capturedUrl = "";
    capturedOpts = {};
    mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
      capturedUrl = url;
      capturedOpts = opts;
      return new Response(JSON.stringify(STUB_REF), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
  });

  it("posts to /apply/v1/service-asset-put with service credentials", async () => {
    await assets.put("images/avatar.png", new Uint8Array([1, 2, 3, 4]));

    assert.equal(capturedUrl, "https://test.run402.com/apply/v1/service-asset-put");
    assert.equal(capturedOpts.method, "POST");
    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer sk_test");
  });

  it("sets x-run402-asset-key header to the key argument", async () => {
    await assets.put("images/avatar.png", new Uint8Array([1, 2, 3, 4]));

    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers["x-run402-asset-key"], "images/avatar.png");
  });

  it("defaults visibility to public and immutable to true", async () => {
    await assets.put("images/avatar.png", new Uint8Array([1, 2, 3, 4]));

    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers["x-run402-asset-visibility"], "public");
    assert.equal(headers["x-run402-asset-immutable"], "true");
  });

  it("forwards explicit visibility and immutable options", async () => {
    await assets.put("data/secret.bin", new Uint8Array([1, 2, 3, 4]), {
      visibility: "private",
      immutable: false,
    });

    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers["x-run402-asset-visibility"], "private");
    assert.equal(headers["x-run402-asset-immutable"], "false");
  });

  it("guesses Content-Type from key extension", async () => {
    await assets.put("styles/main.css", new Uint8Array([46, 99, 108, 115]));

    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers["Content-Type"], "text/css; charset=utf-8");
  });

  it("uses explicit contentType option over guessed extension", async () => {
    await assets.put("data/blob", new Uint8Array([1, 2, 3, 4]), {
      contentType: "application/msgpack",
    });

    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers["Content-Type"], "application/msgpack");
  });

  it("sends raw binary body (not JSON)", async () => {
    const bytes = new Uint8Array([10, 20, 30]);
    await assets.put("file.bin", bytes);

    assert.ok(capturedOpts.body instanceof ArrayBuffer, "body must be ArrayBuffer (binary)");
    assert.notEqual(typeof capturedOpts.body, "string", "body must not be stringified");
  });

  it("accepts a string source — encodes to UTF-8 bytes", async () => {
    await assets.put("hello.txt", "hello");

    assert.ok(capturedOpts.body instanceof ArrayBuffer);
    const decoded = new TextDecoder().decode(capturedOpts.body as ArrayBuffer);
    assert.equal(decoded, "hello");
  });

  it("returns a widened AssetRef with camelCase aliases", async () => {
    const ref = await assets.put("images/avatar.png", new Uint8Array([1, 2, 3, 4]));

    assert.equal(ref.key, "images/avatar.png");
    assert.equal(ref.immutableUrl, STUB_REF.immutable_url);
    assert.equal(ref.contentType, STUB_REF.content_type);
    assert.equal(ref.size, STUB_REF.size_bytes);
    assert.equal(ref.contentSha256, STUB_REF.sha256);
  });
});

describe("assets.put — validation", () => {
  it("throws for empty key", async () => {
    await assert.rejects(
      async () => { await assets.put("", new Uint8Array([1])); },
      /key must be a non-empty string/,
    );
  });

  it("sends empty source bytes for the gateway to refuse", async () => {
    const sent = refuse("body");
    await assert.rejects(
      async () => { await assets.put("file.bin", new Uint8Array([])); },
      gatewayRefused("Asset put failed", "body"),
    );
    assert.equal(sent.length, 1);
  });

  it("throws for object source with both content and bytes", async () => {
    await assert.rejects(
      async () => {
        await assets.put("f.bin", { content: "hi", bytes: new Uint8Array([1]) });
      },
      /provide exactly one of/,
    );
  });

  it("throws on non-ok response and preserves error detail", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({ code: "STORAGE_QUOTA_EXCEEDED", message: "over limit" }), {
        status: 402,
      }),
    );
    await assert.rejects(
      async () => { await assets.put("f.bin", new Uint8Array([1])); },
      (err: unknown) =>
        err instanceof Run402ApiError && err.status === 402 && err.code === "STORAGE_QUOTA_EXCEEDED"
        && /Asset put failed \(402\): STORAGE_QUOTA_EXCEEDED: over limit/.test(err.message),
    );
  });
});

describe("assets.put — v1.49 image-variant fields", () => {
  const IMAGE_REF = {
    ...STUB_REF,
    width_px: 4032,
    height_px: 3024,
    blurhash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
    variant_spec_version: "v1",
    display_url: "https://cdn.run402.com/images/avatar.png",
    display_immutable_url: "https://cdn.run402.com/images/avatar-abc123.png",
    variants: {
      thumb: {
        kind: "thumb",
        format: "webp",
        width_px: 320,
        height_px: 240,
        sha256: "thumb_sha",
        url: "https://cdn.run402.com/images/avatar-abc123-v1-thumb-thumb_sha.webp",
        immutable_url: "https://cdn.run402.com/images/avatar-abc123-v1-thumb-thumb_sha.webp",
        cdn_url: null,
        cdn_immutable_url: null,
      },
      medium: {
        kind: "medium",
        format: "webp",
        width_px: 800,
        height_px: 600,
        sha256: "medium_sha",
        url: "https://cdn.run402.com/images/avatar-abc123-v1-medium-medium_sha.webp",
        immutable_url: "https://cdn.run402.com/images/avatar-abc123-v1-medium-medium_sha.webp",
        cdn_url: null,
        cdn_immutable_url: null,
      },
      large: {
        kind: "large",
        format: "webp",
        width_px: 1920,
        height_px: 1440,
        sha256: "large_sha",
        url: "https://cdn.run402.com/images/avatar-abc123-v1-large-large_sha.webp",
        immutable_url: "https://cdn.run402.com/images/avatar-abc123-v1-large-large_sha.webp",
        cdn_url: null,
        cdn_immutable_url: null,
      },
    },
  };

  it("widens image-intrinsic fields from the gateway response", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify(IMAGE_REF), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const ref = await assets.put("images/avatar.png", new Uint8Array([1, 2, 3, 4]));

    assert.equal(ref.width_px, 4032);
    assert.equal(ref.height_px, 3024);
    assert.equal(ref.blurhash, "LEHV6nWB2yk8pyo0adR*.7kCMdnj");
    assert.equal(ref.variant_spec_version, "v1");
    assert.equal(ref.display_url, "https://cdn.run402.com/images/avatar.png");
  });

  it("widens the variants map keyed by kind", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify(IMAGE_REF), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const ref = await assets.put("images/avatar.png", new Uint8Array([1, 2, 3, 4]));

    assert.ok(ref.variants, "variants should be present for image sources");
    assert.equal(ref.variants?.thumb?.width_px, 320);
    assert.equal(ref.variants?.medium?.width_px, 800);
    assert.equal(ref.variants?.large?.width_px, 1920);
    assert.equal(ref.variants?.thumb?.format, "webp");
    assert.equal(ref.variants?.thumb?.sha256, "thumb_sha");
    assert.equal(ref.variants?.thumb?.url?.includes("v1-thumb-thumb_sha.webp"), true);
  });

  it("widens HEIC sources with display_jpeg variant", async () => {
    const HEIC_REF = {
      ...IMAGE_REF,
      content_type: "image/heic",
      variants: {
        ...IMAGE_REF.variants,
        display_jpeg: {
          kind: "display_jpeg",
          format: "jpeg",
          width_px: 4032,
          height_px: 3024,
          sha256: "display_sha",
          url: "https://cdn.run402.com/images/avatar-abc123-v1-display_jpeg-display_sha.jpg",
          immutable_url: "https://cdn.run402.com/images/avatar-abc123-v1-display_jpeg-display_sha.jpg",
          cdn_url: null,
          cdn_immutable_url: null,
        },
      },
      display_url: "https://cdn.run402.com/images/avatar-abc123-v1-display_jpeg-display_sha.jpg",
    };
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify(HEIC_REF), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const ref = await assets.put("images/photo.heic", new Uint8Array([1, 2, 3]));

    assert.equal(ref.content_type, "image/heic", "source bytes preserved as HEIC");
    assert.equal(ref.variants?.display_jpeg?.format, "jpeg");
    assert.notEqual(ref.display_url, ref.cdn_url, "display_url should diverge from cdn_url for HEIC");
    assert.ok(ref.display_url?.endsWith(".jpg"), "display_url should point to JPEG");
  });

  it("omits image-intrinsic fields for non-image AssetRefs (back-compat)", async () => {
    // Non-image response: gateway returns AssetRef without width_px/variants/etc.
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify(STUB_REF), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const ref = await assets.put("data.bin", new Uint8Array([1, 2, 3]));

    assert.equal(ref.width_px, undefined, "non-image must not have width_px");
    assert.equal(ref.height_px, undefined);
    assert.equal(ref.blurhash, undefined);
    assert.equal(ref.variants, undefined);
    assert.equal(ref.display_url, undefined);
  });
});

// ---------------------------------------------------------------------------
// v1.50 — metadata + exifPolicy on put, and the new assets.list
// ---------------------------------------------------------------------------

describe("assets.put — v1.50 metadata + exifPolicy", () => {
  let capturedOpts: RequestInit = {};
  beforeEach(() => {
    capturedOpts = {};
    mock.method(globalThis, "fetch", async (_url: string, opts: RequestInit) => {
      capturedOpts = opts;
      return new Response(JSON.stringify(STUB_REF), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
  });

  it("always sends x-run402-asset-exif-policy header (default 'keep')", async () => {
    await assets.put("a.png", new Uint8Array([1, 2, 3]));
    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers["x-run402-asset-exif-policy"], "keep");
  });

  it("sends x-run402-asset-exif-policy: strip when opts.exifPolicy='strip'", async () => {
    await assets.put("photo.jpg", new Uint8Array([1, 2, 3]), { exifPolicy: "strip" });
    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers["x-run402-asset-exif-policy"], "strip");
  });

  it("sends an unknown exifPolicy for the gateway to refuse", async () => {
    const sent = refuse("x-run402-asset-exif-policy", "INVALID_EXIF_POLICY");
    await assert.rejects(
      async () => {
        await assets.put("a.png", new Uint8Array([1]), { exifPolicy: "redact" as never });
      },
      gatewayRefused("Asset put failed", "x-run402-asset-exif-policy", "INVALID_EXIF_POLICY"),
    );
    assert.equal((sent[0]!.init.headers as Record<string, string>)["x-run402-asset-exif-policy"], "redact");
  });

  it("encodes metadata as URL-safe base64 JSON in the x-run402-asset-metadata header", async () => {
    await assets.put("a.png", new Uint8Array([1]), {
      metadata: { filename: "hero.jpg", uploaded_by: "user_a", tags: ["banner", "hero"] },
    });
    const headers = capturedOpts.headers as Record<string, string>;
    assert.ok(headers["x-run402-asset-metadata"], "header should be set");
    // Round-trip: base64url-decode → JSON.parse → equal to supplied metadata.
    const decoded = JSON.parse(
      Buffer.from(headers["x-run402-asset-metadata"]!, "base64url").toString("utf8"),
    );
    assert.deepEqual(decoded, {
      filename: "hero.jpg",
      uploaded_by: "user_a",
      tags: ["banner", "hero"],
    });
  });

  it("omits the metadata header when opts.metadata is absent", async () => {
    await assets.put("a.png", new Uint8Array([1]));
    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers["x-run402-asset-metadata"], undefined);
  });

  it("sends nested-object metadata for the gateway to refuse", async () => {
    const sent = refuse("x-run402-asset-metadata", "INVALID_ASSET_METADATA");
    await assert.rejects(
      async () => {
        await assets.put("a.png", new Uint8Array([1]), { metadata: { exif: { camera: "Canon" } } as never });
      },
      gatewayRefused("Asset put failed", "x-run402-asset-metadata", "INVALID_ASSET_METADATA"),
    );
    assert.equal(sent.length, 1);
  });

  it("refuses a metadata value JSON cannot carry, since the header would change it", async () => {
    let fetchCalled = false;
    mock.method(globalThis, "fetch", async () => {
      fetchCalled = true;
      return new Response("{}", { status: 200 });
    });
    await assert.rejects(
      async () => { await assets.put("a.png", new Uint8Array([1]), { metadata: { ratio: Number.NaN } }); },
      /INVALID_ASSET_METADATA: metadata\.ratio/,
    );
    assert.equal(fetchCalled, false);
  });

  it("sends metadata over the 4 KB cap for the gateway to refuse", async () => {
    const sent = refuse("x-run402-asset-metadata", "INVALID_ASSET_METADATA");
    await assert.rejects(
      async () => {
        await assets.put("a.png", new Uint8Array([1]), { metadata: { overflow: "x".repeat(5000) } });
      },
      gatewayRefused("Asset put failed", "x-run402-asset-metadata", "INVALID_ASSET_METADATA"),
    );
    assert.equal(sent.length, 1);
  });

  it("widens v1.50 AssetRef fields from the response", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(
        JSON.stringify({
          ...STUB_REF,
          metadata: { filename: "hero.jpg" },
          image_format: "jpeg",
          image_info: { has_alpha: false, color_space: "srgb" },
          image_exif: { camera_make: "Canon" },
          image_exif_policy: "keep",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const ref = await assets.put("hero.jpg", new Uint8Array([1, 2, 3]));
    assert.deepEqual(ref.metadata, { filename: "hero.jpg" });
    assert.equal(ref.image_format, "jpeg");
    assert.deepEqual(ref.image_info, { has_alpha: false, color_space: "srgb" });
    assert.deepEqual(ref.image_exif, { camera_make: "Canon" });
    assert.equal(ref.image_exif_policy, "keep");
  });
});

describe("assets.list — v1.50 sort + filter + new row fields", () => {
  let capturedUrl = "";
  beforeEach(() => {
    capturedUrl = "";
    mock.method(globalThis, "fetch", async (url: string) => {
      capturedUrl = url;
      return new Response(
        JSON.stringify({
          blobs: [
            {
              key: "images/hero.jpg",
              size_bytes: 12345,
              content_type: "image/jpeg",
              sha256: "abc",
              visibility: "public",
              immutable_suffix: "abc12345",
              created_at: "2026-05-19T10:00:00.000Z",
              updated_at: "2026-05-19T10:00:00.000Z",
              metadata: { filename: "hero.jpg" },
              width_px: 1920,
              height_px: 1080,
              blurhash: "LEHV6n",
              image_format: "jpeg",
              image_info: { color_space: "srgb" },
              image_exif: { camera_make: "Canon" },
              image_exif_policy: "keep",
            },
          ],
          next_cursor: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
  });

  it("issues GET on the project storage listing with the service key as Bearer", async () => {
    const result = await assets.list({ prefix: "images/" });
    assert.match(capturedUrl, /\/projects\/v1\/prj_test\/storage\/blobs\?/);
    assert.match(capturedUrl, /prefix=images%2F/);
    assert.equal(result.blobs.length, 1);
    assert.equal(result.next_cursor, null);
  });

  it("hands back the gateway's has_more and reset, so a caller can tell the last page and a restarted listing", async () => {
    const page = (body: Record<string, unknown>) => mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({ blobs: [], ...body }), { status: 200, headers: { "Content-Type": "application/json" } }));
    page({ next_cursor: "C1", has_more: true, reset: false });
    assert.deepEqual(await assets.list({}), { blobs: [], next_cursor: "C1", has_more: true, reset: false });
    page({ next_cursor: null, has_more: false, reset: true });
    const restarted = await assets.list({ cursor: "stale" });
    assert.deepEqual([restarted.has_more, restarted.reset], [false, true]);
    // a gateway that sends neither: more is what a cursor says, and nothing restarted
    page({ next_cursor: "C2" });
    const bare = await assets.list({});
    assert.deepEqual([bare.has_more, bare.reset], [true, false]);
  });

  it("propagates sort + filter to query params", async () => {
    await assets.list({
      sort: "createdAt:desc",
      filter: {
        uploaded_by: "user_a",
        tag: "hero",
        format: "jpeg",
        is_image: true,
        min_width: 1920,
      },
    });
    assert.match(capturedUrl, /sort=createdAt%3Adesc/);
    assert.match(capturedUrl, /filter_uploaded_by=user_a/);
    assert.match(capturedUrl, /filter_tag=hero/);
    assert.match(capturedUrl, /filter_format=jpeg/);
    assert.match(capturedUrl, /filter_is_image=true/);
    assert.match(capturedUrl, /filter_min_width=1920/);
    assert.doesNotMatch(capturedUrl, /filter\./); // the gateway refuses dotted keys with INVALID_FILTER_KEY
  });

  it("omits sort when default (key:asc)", async () => {
    await assets.list({});
    assert.doesNotMatch(capturedUrl, /sort=/);
  });

  it("returns top-level v1.50 fields on each row", async () => {
    const result = await assets.list({});
    const row = result.blobs[0]!;
    assert.deepEqual(row.metadata, { filename: "hero.jpg" });
    assert.equal(row.width_px, 1920);
    assert.equal(row.height_px, 1080);
    assert.equal(row.blurhash, "LEHV6n");
    assert.equal(row.image_format, "jpeg");
    assert.deepEqual(row.image_info, { color_space: "srgb" });
    assert.deepEqual(row.image_exif, { camera_make: "Canon" });
    assert.equal(row.image_exif_policy, "keep");
  });

  it("sends an unknown filter key for the gateway to refuse", async () => {
    const sent = refuse("filter_customField", "INVALID_FILTER_KEY");
    await assert.rejects(
      async () => { await assets.list({ filter: { customField: "x" } as never }); },
      gatewayRefused("Asset list failed", "filter_customField", "INVALID_FILTER_KEY"),
    );
    assert.match(sent[0]!.url, /filter_customField=x/);
  });

  it("refuses a filter that is not an object before the HTTP call", async () => {
    let fetchCalled = false;
    mock.method(globalThis, "fetch", async () => {
      fetchCalled = true;
      return new Response("{}", { status: 200 });
    });
    await assert.rejects(async () => { await assets.list({ filter: "tag" as never }); }, /INVALID_FILTER_KEY/);
    assert.equal(fetchCalled, false);
  });

  it("sends an unknown sort for the gateway to refuse", async () => {
    const sent = refuse("sort", "INVALID_SORT");
    await assert.rejects(
      async () => { await assets.list({ sort: "size:asc" as never }); },
      gatewayRefused("Asset list failed", "sort", "INVALID_SORT"),
    );
    assert.match(sent[0]!.url, /sort=size%3Aasc/);
  });

  it("sends a non-boolean filter.is_image for the gateway to refuse", async () => {
    refuse("filter_is_image", "INVALID_FILTER_VALUE");
    await assert.rejects(
      async () => { await assets.list({ filter: { is_image: "yes" } as never }); },
      gatewayRefused("Asset list failed", "filter_is_image", "INVALID_FILTER_VALUE"),
    );
  });

  it("sends a non-integer dimension filter for the gateway to refuse", async () => {
    const sent = refuse("filter_min_width", "INVALID_FILTER_VALUE");
    await assert.rejects(
      async () => { await assets.list({ filter: { min_width: 1.5 } }); },
      gatewayRefused("Asset list failed", "filter_min_width", "INVALID_FILTER_VALUE"),
    );
    assert.match(sent[0]!.url, /filter_min_width=1\.5/);
  });

  it("propagates cursor for pagination", async () => {
    await assets.list({ cursor: "abc-cursor" });
    assert.match(capturedUrl, /cursor=abc-cursor/);
  });
});

describe("assets.fromRef — re-hydrate a stored AssetRef", () => {
  it("rehydrates a v1.49+ shape with variants + camelCase aliases", () => {
    const stored = {
      key: "images/hero.heic",
      sha256: "src-sha-9999",
      size_bytes: 1024000,
      content_type: "image/heic",
      visibility: "public",
      immutable: true,
      url: "https://cdn.run402.com/images/hero.heic",
      immutable_url: "https://cdn.run402.com/images/hero.heic@src-sha-9999",
      cdn_url: "https://kychon.com/_blob/images/hero.heic",
      cdn_immutable_url: "https://kychon.com/_blob/images/hero.heic@src-sha-9999",
      sri: null,
      etag: "src-sha-9999",
      content_digest: "sha256-src-sha-9999",
      width_px: 4032,
      height_px: 3024,
      blurhash: "LKO2:N%2Tw=^]~RBVZRi};RPxuwH",
      variant_spec_version: "v1",
      display_url: "https://cdn.run402.com/images/hero-display.jpg",
      display_immutable_url: "https://cdn.run402.com/images/hero-display.jpg@var-sha-jpeg",
      variants: {
        thumb: {
          kind: "thumb",
          format: "webp",
          width_px: 320,
          height_px: 240,
          sha256: "thumb-sha",
          url: "https://cdn.run402.com/thumb.webp",
          immutable_url: "https://cdn.run402.com/thumb.webp@thumb-sha",
          cdn_url: "https://kychon.com/_blob/thumb.webp",
          cdn_immutable_url: "https://kychon.com/_blob/thumb.webp@thumb-sha",
        },
        large: {
          kind: "large",
          format: "webp",
          width_px: 1920,
          height_px: 1440,
          sha256: "large-sha",
          url: "https://cdn.run402.com/large.webp",
          immutable_url: "https://cdn.run402.com/large.webp@large-sha",
          cdn_url: "https://kychon.com/_blob/large.webp",
          cdn_immutable_url: "https://kychon.com/_blob/large.webp@large-sha",
        },
        display_jpeg: {
          kind: "display_jpeg",
          format: "jpeg",
          width_px: 4032,
          height_px: 3024,
          sha256: "var-sha-jpeg",
          url: "https://cdn.run402.com/display.jpg",
          immutable_url: "https://cdn.run402.com/display.jpg@var-sha-jpeg",
          cdn_url: "https://kychon.com/_blob/display.jpg",
          cdn_immutable_url: "https://kychon.com/_blob/display.jpg@var-sha-jpeg",
        },
      },
    };
    const ref = assets.fromRef(stored);
    // Snake + camel are both populated.
    assert.equal(ref.sha256, "src-sha-9999");
    assert.equal(ref.cdn_url, "https://kychon.com/_blob/images/hero.heic");
    assert.equal(ref.cdnUrl, "https://kychon.com/_blob/images/hero.heic");
    assert.equal(ref.contentType, "image/heic");
    assert.equal(ref.contentSha256, "src-sha-9999");
    // v1.49 fields preserved.
    assert.equal(ref.width_px, 4032);
    assert.equal(ref.blurhash, "LKO2:N%2Tw=^]~RBVZRi};RPxuwH");
    assert.equal(ref.display_url, "https://cdn.run402.com/images/hero-display.jpg");
    // Variants typed correctly.
    assert.equal(ref.variants?.thumb?.format, "webp");
    assert.equal(ref.variants?.large?.width_px, 1920);
    assert.equal(ref.variants?.display_jpeg?.format, "jpeg");
  });

  it("tolerates a pre-v1.49 stored shape (no variants/intrinsics)", () => {
    const stored = {
      key: "data/manifest.json",
      sha256: "manifest-sha",
      size_bytes: 256,
      content_type: "application/json",
      visibility: "public",
      immutable: false,
      url: "https://cdn.run402.com/data/manifest.json",
      immutable_url: null,
      cdn_url: null,
      cdn_immutable_url: null,
      sri: null,
      etag: "manifest-sha",
      content_digest: "sha256-manifest-sha",
    };
    const ref = assets.fromRef(stored);
    assert.equal(ref.sha256, "manifest-sha");
    assert.equal(ref.immutableUrl, null);
    // Optional fields absent (not synthesized to undefined-as-property).
    assert.equal(Object.prototype.hasOwnProperty.call(ref, "variants"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(ref, "width_px"), false);
  });

  it("throws on null / undefined / array inputs", () => {
    assert.throws(() => assets.fromRef(null), /null\/undefined/);
    assert.throws(() => assets.fromRef(undefined), /null\/undefined/);
    assert.throws(() => assets.fromRef([] as unknown), /plain object/);
    assert.throws(() => assets.fromRef("not an object" as unknown), /plain object/);
  });
});

// ---------------------------------------------------------------------------
// assets.list URL fields + assets.delete (kychee-com/run402-private#814)
// ---------------------------------------------------------------------------

describe("assets.list — URL fields on each row", () => {
  const thumb = {
    kind: "thumb",
    format: "webp",
    width_px: 320,
    height_px: 180,
    sha256: "9b21fa00",
    url: "https://pr-aaaaaa.run402.com/_blob/m/hero-3a7fc02e-v1-thumb-9b21fa00.webp",
    immutable_url: "https://pr-aaaaaa.run402.com/_blob/m/hero-3a7fc02e-v1-thumb-9b21fa00.webp",
    cdn_url: "https://pr-aaaaaa.run402.com/_blob/m/hero-3a7fc02e-v1-thumb-9b21fa00.webp",
    cdn_immutable_url: "https://pr-aaaaaa.run402.com/_blob/m/hero-3a7fc02e-v1-thumb-9b21fa00.webp",
  };
  const base = {
    size_bytes: 1,
    content_type: "image/jpeg",
    sha256: "3a7fc02e",
    visibility: "public",
    immutable_suffix: "3a7fc02e",
    created_at: "2026-10-06T10:00:00.000Z",
    updated_at: "2026-10-06T10:00:00.000Z",
    metadata: null,
  };
  const preparedVideo = {
    spec_version: "v1",
    duration_seconds: 42,
    width: 1280,
    height: 720,
    web: { kind: "video_web", content_type: "video/mp4", size_bytes: 1000, sha256: "aa" },
    poster: { kind: "video_poster", content_type: "image/jpeg", size_bytes: 10, sha256: "bb" },
    transcript: null,
    stills: { count: 3, manifest: { kind: "video_stills", content_type: "application/json", size_bytes: 400, sha256: "cc" } },
  };
  beforeEach(() => {
    mock.method(globalThis, "fetch", async () =>
      new Response(
        JSON.stringify({
          blobs: [
            {
              ...base,
              key: "m/hero.jpg",
              immutable: true,
              url: "https://pr-aaaaaa.run402.com/_blob/m/hero.jpg",
              immutable_url: "https://pr-aaaaaa.run402.com/_blob/m/hero-3a7fc02e.jpg",
              cdn_url: "https://pr-aaaaaa.run402.com/_blob/m/hero.jpg",
              cdn_immutable_url: "https://pr-aaaaaa.run402.com/_blob/m/hero-3a7fc02e.jpg",
              variant_spec_version: "v1",
              display_url: "https://pr-aaaaaa.run402.com/_blob/m/hero.jpg",
              display_immutable_url: "https://pr-aaaaaa.run402.com/_blob/m/hero-3a7fc02e.jpg",
              variants: { thumb },
              blurhash_data_url: "data:image/png;base64,AAAA",
              asset_schema: "v1.54",
            },
            { ...base, key: "legacy.bin" },
            { ...base, key: "v/talk.mov", content_type: "video/quicktime", video: preparedVideo },
          ],
          next_cursor: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ));
  });

  it("passes url, immutable_url, cdn fields and variants through", async () => {
    const { blobs } = await assets.list({});
    const row = blobs[0]!;
    assert.equal(row.immutable, true);
    assert.equal(row.url, "https://pr-aaaaaa.run402.com/_blob/m/hero.jpg");
    assert.equal(row.cdn_url, "https://pr-aaaaaa.run402.com/_blob/m/hero.jpg");
    assert.equal(row.immutable_url, "https://pr-aaaaaa.run402.com/_blob/m/hero-3a7fc02e.jpg");
    assert.equal(row.cdn_immutable_url, "https://pr-aaaaaa.run402.com/_blob/m/hero-3a7fc02e.jpg");
    assert.equal(row.variant_spec_version, "v1");
    assert.equal(row.display_url, "https://pr-aaaaaa.run402.com/_blob/m/hero.jpg");
    assert.deepEqual(row.variants?.thumb, thumb);
    assert.equal(row.blurhash_data_url, "data:image/png;base64,AAAA");
    assert.equal(row.asset_schema, "v1.54");
  });

  it("omits URL fields a gateway did not send", async () => {
    const { blobs } = await assets.list({});
    const row = blobs[1]!;
    for (const field of ["immutable", "url", "cdn_url", "variants", "variant_spec_version", "video"]) {
      assert.equal(field in row, false, field);
    }
  });

  it("passes a prepared video's outputs through", async () => {
    const { blobs } = await assets.list({});
    assert.deepEqual(blobs[2]!.video, preparedVideo);
  });
});

describe("assets.delete", () => {
  let captured: { url: string; init: RequestInit } | null = null;
  let response: Response;
  beforeEach(() => {
    captured = null;
    response = new Response(
      JSON.stringify({
        deleted: true,
        key: "media/a b.jpg",
        revoked_immutable_refs: 4,
        cache_invalidation: { status: "submitted", paths: ["/_blob/media/a b.jpg"], invalidation_id: "I1" },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      captured = { url, init };
      return response;
    });
  });

  it("issues DELETE on the project storage blob route with the service key, segments encoded", async () => {
    await assets.delete("media/a b.jpg");
    assert.equal(captured!.url, "https://test.run402.com/projects/v1/prj_test/storage/blob/media/a%20b.jpg");
    assert.equal(captured!.init.method, "DELETE");
    assert.equal((captured!.init.headers as Record<string, string>).Authorization, "Bearer sk_test");
  });

  it("returns the gateway's delete result", async () => {
    const result = await assets.delete("media/a b.jpg");
    assert.deepEqual(result, {
      deleted: true,
      key: "media/a b.jpg",
      revoked_immutable_refs: 4,
      cache_invalidation: { status: "submitted", paths: ["/_blob/media/a b.jpg"], invalidation_id: "I1" },
      signed_url_revocation: null,
    });
  });

  it("returns the revocation of a private key's signed URLs", async () => {
    response = new Response(
      JSON.stringify({
        deleted: true,
        key: "family/photo.jpg",
        revoked_immutable_refs: 0,
        cache_invalidation: null,
        signed_url_revocation: { status: "submitted" },
      }),
      { status: 200 },
    );
    const result = await assets.delete("family/photo.jpg");
    assert.deepEqual(result.signed_url_revocation, { status: "submitted" });
  });

  it("returns a null cache_invalidation for a private key", async () => {
    response = new Response(
      JSON.stringify({ deleted: true, key: "p.bin", revoked_immutable_refs: 0, cache_invalidation: null }),
      { status: 200 },
    );
    const result = await assets.delete("p.bin");
    assert.equal(result.cache_invalidation, null);
  });

  it("throws with the status on a missing key", async () => {
    response = new Response(JSON.stringify({ error: "Blob not found" }), { status: 404 });
    await assert.rejects(() => assets.delete("nope.bin"), /Asset delete failed \(404\): Blob not found/);
  });

  it("rejects an empty key before any HTTP call", async () => {
    await assert.rejects(() => assets.delete(""), /key must be a non-empty string/);
    assert.equal(captured, null);
  });
});

describe("assets.sign", () => {
  let captured: { url: string; init: RequestInit } | null = null;
  let response: Response;
  beforeEach(() => {
    captured = null;
    response = new Response(
      JSON.stringify({
        signed_url: "https://s3.example.com/_cas/bb/rest?X-Amz-Signature=x",
        expires_at: "2030-01-01T01:00:00.000Z",
        expires_in: 600,
        variant: "medium",
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      captured = { url, init };
      return response;
    });
  });

  it("POSTs the project blob sign route with the service key and the variant", async () => {
    const result = await assets.sign("family/a b.jpg", { variant: "medium", ttl_seconds: 600 });
    assert.equal(captured!.url, "https://test.run402.com/projects/v1/prj_test/storage/blob/family/a%20b.jpg/sign");
    assert.equal(captured!.init.method, "POST");
    assert.equal((captured!.init.headers as Record<string, string>).Authorization, "Bearer sk_test");
    assert.deepEqual(JSON.parse(String(captured!.init.body)), { ttl_seconds: 600, variant: "medium" });
    assert.deepEqual(result, {
      signed_url: "https://s3.example.com/_cas/bb/rest?X-Amz-Signature=x",
      expires_at: "2030-01-01T01:00:00.000Z",
      expires_in: 600,
      variant: "medium",
    });
  });

  it("sends a still's index with video_still, and returns the index signed", async () => {
    response = new Response(
      JSON.stringify({ signed_url: "https://cdn.example.com/s", expires_at: "2030-01-01T01:00:00.000Z", expires_in: 3600, variant: "video_still", index: 2 }),
      { status: 200 },
    );
    const result = await assets.sign("albums/page1.mp4", { variant: "video_still", index: 2 });
    assert.deepEqual(JSON.parse(String(captured!.init.body)), { variant: "video_still", index: 2 });
    assert.equal(result.variant, "video_still");
    assert.equal(result.index, 2);
  });

  it("sends an empty body and returns no variant for the original", async () => {
    response = new Response(
      JSON.stringify({ signed_url: "https://s3.example.com/o", expires_at: "2030-01-01T01:00:00.000Z", expires_in: 3600 }),
      { status: 200 },
    );
    const result = await assets.sign("doc.pdf");
    assert.deepEqual(JSON.parse(String(captured!.init.body)), {});
    assert.equal("variant" in result, false);
  });

  it("throws with the gateway's code when the key has no such variant", async () => {
    response = new Response(
      JSON.stringify({ code: "RESOURCE_NOT_FOUND", message: "Blob doc.pdf has no thumb variant" }),
      { status: 404 },
    );
    await assert.rejects(
      () => assets.sign("doc.pdf", { variant: "thumb" }),
      /Asset sign failed \(404\): RESOURCE_NOT_FOUND: Blob doc.pdf has no thumb variant/,
    );
  });

  it("refuses an empty key before any HTTP call", async () => {
    await assert.rejects(() => assets.sign(""), /key must be a non-empty string/);
    assert.equal(captured, null);
  });

  it("sends an unknown variant and a bad ttl for the gateway to refuse, naming the field", async () => {
    let sent = refuse("variant");
    await assert.rejects(() => assets.sign("a.jpg", { variant: "huge" as never }), gatewayRefused("Asset sign failed", "variant"));
    assert.deepEqual(JSON.parse(String(sent[0]!.init.body)), { variant: "huge" });
    mock.restoreAll();
    sent = refuse("ttl_seconds", "VALIDATION_FAILED", { min: 60, max: 604800 });
    await assert.rejects(
      () => assets.sign("a.jpg", { ttl_seconds: 5 }),
      (err: unknown) => {
        gatewayRefused("Asset sign failed", "ttl_seconds")(err);
        assert.equal((err as InstanceType<typeof Run402ApiError>).details.min, 60);
        assert.equal((err as InstanceType<typeof Run402ApiError>).details.max, 604800);
        return true;
      },
    );
    assert.deepEqual(JSON.parse(String(sent[0]!.init.body)), { ttl_seconds: 5 });
  });

});

describe("assets.signMany", () => {
  let captured: { url: string; init: RequestInit } | null = null;
  let response: Response;
  beforeEach(() => {
    captured = null;
    response = new Response(
      JSON.stringify({
        items: [
          { key: "family/a.jpg", variant: "thumb", signed_url: "https://s3.example.com/t" },
          { key: "family/a.jpg", signed_url: "https://s3.example.com/o" },
          {
            key: "gone.jpg",
            variant: "medium",
            error: { code: "RESOURCE_NOT_FOUND", message: "Blob gone.jpg not found", details: { field: "key" } },
          },
        ],
        expires_at: "2030-01-01T01:00:00.000Z",
        expires_in: 600,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
    mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      captured = { url, init };
      return response;
    });
  });

  it("POSTs the project blobs/sign once and answers every item in order", async () => {
    const result = await assets.signMany(
      [{ key: "family/a.jpg", variant: "thumb" }, { key: "family/a.jpg" }, { key: "gone.jpg", variant: "medium" }],
      { ttl_seconds: 600 },
    );
    assert.equal(captured!.url, "https://test.run402.com/projects/v1/prj_test/storage/blobs/sign");
    assert.equal(captured!.init.method, "POST");
    assert.equal((captured!.init.headers as Record<string, string>).Authorization, "Bearer sk_test");
    assert.deepEqual(JSON.parse(String(captured!.init.body)), {
      items: [{ key: "family/a.jpg", variant: "thumb" }, { key: "family/a.jpg" }, { key: "gone.jpg", variant: "medium" }],
      ttl_seconds: 600,
    });
    assert.deepEqual(result, {
      items: [
        { key: "family/a.jpg", variant: "thumb", signed_url: "https://s3.example.com/t" },
        { key: "family/a.jpg", signed_url: "https://s3.example.com/o" },
        {
          key: "gone.jpg",
          variant: "medium",
          error: { code: "RESOURCE_NOT_FOUND", message: "Blob gone.jpg not found", details: { field: "key" } },
        },
      ],
      expires_at: "2030-01-01T01:00:00.000Z",
      expires_in: 600,
    });
  });

  it("passes a still's index through and echoes it on the answer", async () => {
    response = new Response(
      JSON.stringify({
        items: [{ key: "albums/page1.mp4", variant: "video_still", index: 4, signed_url: "https://cdn.example.com/s4" }],
        expires_at: "2030-01-01T01:00:00.000Z",
        expires_in: 3600,
      }),
      { status: 200 },
    );
    const result = await assets.signMany([{ key: "albums/page1.mp4", variant: "video_still", index: 4 }]);
    assert.deepEqual(JSON.parse(String(captured!.init.body)).items, [{ key: "albums/page1.mp4", variant: "video_still", index: 4 }]);
    assert.deepEqual(result.items[0], { key: "albums/page1.mp4", variant: "video_still", index: 4, signed_url: "https://cdn.example.com/s4" });
  });

  it("can be passed unbound, as a signer callback", async () => {
    const { signMany } = assets;
    await signMany([{ key: "family/a.jpg" }]);
    assert.deepEqual(JSON.parse(String(captured!.init.body)), { items: [{ key: "family/a.jpg" }] });
  });

  it("throws with the gateway's code when the request is refused", async () => {
    response = new Response(
      JSON.stringify({ code: "VALIDATION_FAILED", message: "items[0].variant must be one of: thumb" }),
      { status: 400 },
    );
    await assert.rejects(() => assets.signMany([{ key: "a.jpg" }]), /Asset sign failed \(400\): VALIDATION_FAILED/);
  });

  it("refuses items that are not an array before any HTTP call", async () => {
    await assert.rejects(() => assets.signMany("a.jpg" as never), /items must be an array/);
    assert.equal(captured, null);
  });

  it("sends empty, oversized, keyless, unknown-variant and bad-ttl requests for the gateway to refuse", async () => {
    const cases: Array<[() => Promise<unknown>, string]> = [
      [() => assets.signMany([]), "items"],
      [() => assets.signMany(Array.from({ length: 1001 }, (_, i) => ({ key: `k${i}` }))), "items"],
      [() => assets.signMany([{ key: "" }]), "items[0].key"],
      [() => assets.signMany([{ key: "a.jpg" }, { key: "a.jpg", variant: "huge" as never }]), "items[1].variant"],
      [() => assets.signMany([{ key: "a.jpg" }], { ttl_seconds: 30 }), "ttl_seconds"],
    ];
    for (const [call, field] of cases) {
      mock.restoreAll();
      const sent = refuse(field);
      await assert.rejects(call, gatewayRefused("Asset sign failed", field));
      assert.equal(sent.length, 1);
    }
  });

});
