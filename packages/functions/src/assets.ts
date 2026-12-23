/**
 * `assets` namespace — in-function blob upload via the unified-apply substrate.
 *
 * Calls `POST /apply/v1/service-asset-put` with service-key auth. The gateway
 * runs the same activation sub-transaction the wallet-auth apply hero uses
 * (`promoteStagedAssetSlice`), so visibility, immutable-URL retention, and
 * per-unique-hash storage billing all behave identically to deploy-time
 * `r.project(id).apply({ assets: { put: [...] } })`.
 */

import { apiErrorFromResponse } from "./api-error.js";
import { config } from "./config.js";
import { abortUpload, completeUpload, createUpload, getUpload, renewUpload } from "./asset-uploads.js";
import { platformFetch } from "./platform-fetch.js";


/**
 * The project's storage routes (`/projects/v1/:project_id/storage`). The
 * function's service key authorizes there as the project's own credential,
 * sent as `Authorization: Bearer` like `adminDb()`'s SQL and REST.
 */
function storageBase(): string {
  return config.API_BASE + "/projects/v1/" + encodeURIComponent(config.PROJECT_ID) + "/storage";
}

function serviceKeyHeaders(): Record<string, string> {
  return { Authorization: "Bearer " + config.SERVICE_KEY };
}

export type AssetVisibility = "public" | "private";

export interface AssetPutSource {
  content?: string;
  bytes?: Uint8Array;
}

export type AssetPutSourceInput = string | Uint8Array | AssetPutSource;

export interface AssetPutOptions {
  contentType?: string;
  visibility?: AssetVisibility;
  /**
   * When `true` (default), the returned `immutableUrl` is content-addressed
   * and the underlying `internal.asset_versions` row is retained per the
   * project's tier. When `false`, only the mutable `url` is meaningful;
   * `immutableUrl` is null.
   */
  immutable?: boolean;
  /**
   * Caller-provided per-key metadata persisted to
   * `internal.blobs.metadata`. Flat object; values must be string, number,
   * boolean, or string[]. Nested objects are rejected. Serialized size cap:
   * 4 KB. The gateway judges these rules: a bad shape throws `Run402ApiError`
   * (`code: "INVALID_ASSET_METADATA"`), whose `details.field` is the header
   * the helper sends it in, `x-run402-asset-metadata`.
   *
   * Last-write-wins on re-upload — omitting `metadata` on a subsequent put
   * for the same key clears any previously-stored metadata.
   */
  metadata?: Record<string, string | number | boolean | string[]>;
  /**
   * EXIF policy applied to the indexed `image_exif` JSONB on
   * `internal.blobs`. `'keep'` (default) stores the full EXIF object;
   * `'strip'` keeps only the allowlist (camera_make / camera_model /
   * lens_model / exposure_time / f_number / iso / focal_length /
   * datetime_*). Original CAS bytes are NEVER mutated under either policy.
   * Any other value throws `Run402ApiError` (`code: "INVALID_EXIF_POLICY"`),
   * whose `details.field` is the header the helper sends it in,
   * `x-run402-asset-exif-policy`.
   */
  exifPolicy?: "keep" | "strip";
}

/**
 * Resolved asset reference. Wire shape matches the AssetRef the SDK's
 * `r.project(id).apply` and `r.assets.put` return, so HTML rendered against
 * these URLs is byte-identical to the deploy-time path.
 *
 * Mutable URL: `url` (and `cdnUrl`).
 * Immutable URL: `immutableUrl` (and `cdnImmutableUrl`) — content-hashed
 * suffix, suitable for SRI + indefinite caching.
 *
 * snake_case (`immutable_url`, `size_bytes`, `content_type`) and camelCase
 * (`immutableUrl`, `size`, `contentType`) aliases are both emitted so
 * existing callers and the SDK's surface keep working without translation.
 */
/**
 * Per-variant entry returned in `AssetRef.variants` (gateway v1.49+).
 *
 * Each generated image variant carries its serving URL, immutable
 * (sha-suffixed) URL, display-oriented dimensions, format, and its own
 * content SHA. URLs are `null` when the source is private (`visibility:
 * "private"`).
 */
export interface AssetVariant {
  kind: "thumb" | "medium" | "large" | "display_jpeg";
  format: "webp" | "jpeg";
  width_px: number;
  height_px: number;
  /** Hex sha256 of the encoded variant bytes. */
  sha256: string;
  url: string | null;
  immutable_url: string | null;
  cdn_url: string | null;
  cdn_immutable_url: string | null;
}

/** v1.50 — descriptive image-intrinsic info. All fields optional; populated
 *  only for image uploads (image_format !== null). */
export interface ImageInfo {
  has_alpha?: boolean;
  color_space?: string;
  animated?: boolean;
  frame_count?: number;
  bit_depth?: number;
  orientation?: number;
}

export interface AssetRef {
  key: string;
  sha256: string;
  size_bytes: number;
  content_type: string;
  visibility: AssetVisibility;
  immutable: boolean;
  url: string | null;
  immutable_url: string | null;
  cdn_url: string | null;
  cdn_immutable_url: string | null;
  sri: string | null;
  etag: string;
  content_digest: string;
  // camelCase aliases for SDK parity.
  immutableUrl: string | null;
  cdnUrl: string | null;
  cdnImmutableUrl: string | null;
  size: number;
  contentType: string;
  contentSha256: string;

  // ─── v1.50 — caller metadata + image intrinsics ──────────────────────────
  // Flat top-level fields matching `internal.blobs` column names. The
  // variants change already shipped `width_px` / `height_px` / `blurhash`
  // as top-level; v1.50 adds the remaining image-intrinsic + caller-metadata
  // columns alongside in the same flat shape.

  /** Caller-provided per-key metadata (`internal.blobs.metadata` JSONB).
   *  `null` when no metadata was supplied at the last upload. */
  metadata?: Record<string, string | number | boolean | string[]> | null;
  /** Bare image format (`internal.blobs.image_format`). One of `'jpeg' |
   *  'png' | 'webp' | 'avif' | 'tiff' | 'svg' | 'bmp' | 'heic'`. `null` for
   *  non-images. */
  image_format?: string | null;
  /** Descriptive image-intrinsic fields (`internal.blobs.image_info`). */
  image_info?: ImageInfo | null;
  /** Extracted EXIF tags (`internal.blobs.image_exif`). Snake_case keys,
   *  policy-filtered per `image_exif_policy`. `null` when the image has no
   *  EXIF or no allowlisted tags survived `'strip'`. */
  image_exif?: Record<string, unknown> | null;
  /** Which EXIF policy was applied at upload (`'keep' | 'strip' | null`).
   *  `null` for non-images. */
  image_exif_policy?: "keep" | "strip" | null;

  // ─── v1.49 — image-intrinsic fields ───────────────────────────────────────
  // All optional; populated only when the gateway encoded the source through
  // the image-variant pipeline (image MIMEs above 320×320). Non-images and
  // smaller sources keep these as `undefined`.

  /** Display-oriented width (post-EXIF rotate). */
  width_px?: number;
  /** Display-oriented height (post-EXIF rotate). */
  height_px?: number;
  /** ~30-byte LQIP placeholder. Decode client-side with the `blurhash` npm
   *  package; render before the real image is ready to eliminate CLS. */
  blurhash?: string;
  /** Pins the URLs and variant identities to a specific encoder generation.
   *  Bumping this string (gateway-side) produces new variant URLs without
   *  invalidating older ones. */
  variant_spec_version?: string;
  /** Browser-displayable URL. For jpeg/png/webp/avif sources this equals
   *  `cdn_url`. For HEIC/HEIF sources, this points at the JPEG `display_jpeg`
   *  variant so `<img src>` renders correctly without app-side branching. */
  display_url?: string | null;
  display_immutable_url?: string | null;
  /** Keyed by variant kind. `thumb`/`medium`/`large` are present for any
   *  successfully-encoded image source ≥ 320×320. `display_jpeg` is present
   *  only for HEIC/HEIF sources. */
  variants?: {
    thumb?: AssetVariant;
    medium?: AssetVariant;
    large?: AssetVariant;
    display_jpeg?: AssetVariant;
  };

  /** A video upload that declared `video`, once run402 prepared it: the web
   *  copy, the poster, the transcript and the stills, each signed with
   *  `assets.sign(key, { variant: "video_web" | "video_poster" | "video_transcript" | "video_stills" })`,
   *  and one still with `assets.sign(key, { variant: "video_still", index })`. */
  video?: AssetVideo;

  // ─── v1.54 — asset shape-contract fields ─────────────────────────────────
  // Both populated atomically at upload time when the gateway encoder runs.
  // Surfaced on the AssetRef so consumers (`<Run402Image>`, `r.assets.fromRef`)
  // can render placeholders + apply schema-filtered strict-mode without an
  // extra DB roundtrip.

  /** Pre-decoded PNG data URL (~600-1200 bytes typical at 16×16) computed
   *  once at upload time from the canonical pinned BlurHash decoder.
   *  `<Run402Image>` emits this as the placeholder `background-image` so
   *  render is pure-local (no SSR-time decode). `null` when the decoder
   *  failed on otherwise-valid input (rare). */
  blurhash_data_url?: string | null;
  /** Semver shape-contract stamp recording the highest contract this row's
   *  fields satisfy. `null` for partial-shape rows (e.g., missing
   *  `display_jpeg` on a HEIC source). Read by `<Run402Image>` strict-mode
   *  when configured with `imageDefaults.strict: { onSchema: ">=v1.49" }` to
   *  skip legacy rows. */
  asset_schema?: "v1.49" | "v1.50" | "v1.54" | null;
}

const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  svg: "image/svg+xml",
  webp: "image/webp",
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  json: "application/json",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  pdf: "application/pdf",
  zip: "application/zip",
  tgz: "application/gzip",
  gz: "application/gzip",
};

function guessContentType(key: string): string {
  const dot = key.lastIndexOf(".");
  if (dot < 0) return "application/octet-stream";
  const ext = key.slice(dot + 1).toLowerCase();
  return CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream";
}

function normalizeSource(source: AssetPutSourceInput): Uint8Array {
  if (typeof source === "string") {
    return new TextEncoder().encode(source);
  }
  if (source instanceof Uint8Array) {
    return source;
  }
  if (source && typeof source === "object") {
    if (source.content !== undefined && source.bytes !== undefined) {
      // local-check: argument — the source is the call's own argument, and it names two byte sources
      throw new Error(
        "assets.put: provide exactly one of `content` or `bytes` in source",
      );
    }
    if (typeof source.content === "string") {
      return new TextEncoder().encode(source.content);
    }
    if (source.bytes instanceof Uint8Array) {
      return source.bytes;
    }
  }
  // local-check: argument — the source is the call's own argument, of a type the helper cannot read bytes from
  throw new Error(
    "assets.put: source must be a string, Uint8Array, or { content | bytes } object",
  );
}

function widenVariants(input: unknown): AssetRef["variants"] {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const src = input as Record<string, unknown>;
  const variants: NonNullable<AssetRef["variants"]> = {};
  for (const kind of ["thumb", "medium", "large", "display_jpeg"] as const) {
    const v = src[kind];
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const variantRaw = v as Record<string, unknown>;
      variants[kind] = {
        kind,
        format: (variantRaw.format === "jpeg" ? "jpeg" : "webp"),
        width_px: Number(variantRaw.width_px ?? 0),
        height_px: Number(variantRaw.height_px ?? 0),
        sha256: String(variantRaw.sha256 ?? ""),
        url: (variantRaw.url as string | null) ?? null,
        immutable_url: (variantRaw.immutable_url as string | null) ?? null,
        cdn_url: (variantRaw.cdn_url as string | null) ?? null,
        cdn_immutable_url: (variantRaw.cdn_immutable_url as string | null) ?? null,
      };
    }
  }
  return Object.keys(variants).length === 0 ? undefined : variants;
}

function widenAssetRef(raw: Record<string, unknown>): AssetRef {
  const url = (raw.url as string | null) ?? null;
  const immutableUrl = (raw.immutable_url as string | null) ?? null;
  const cdnUrl = (raw.cdn_url as string | null) ?? null;
  const cdnImmutableUrl = (raw.cdn_immutable_url as string | null) ?? null;

  // v1.49 image-intrinsic pass-through. Only attach the fields if the gateway
  // returned them (image MIMEs ≥ 320×320). For non-images the gateway omits
  // them entirely; we mirror that by not adding `undefined` slots either.
  const widthPx = typeof raw.width_px === "number" ? raw.width_px : undefined;
  const heightPx = typeof raw.height_px === "number" ? raw.height_px : undefined;
  const blurhash = typeof raw.blurhash === "string" ? raw.blurhash : undefined;
  const variantSpecVersion = typeof raw.variant_spec_version === "string"
    ? raw.variant_spec_version
    : undefined;
  const displayUrl = typeof raw.display_url === "string"
    ? raw.display_url
    : raw.display_url === null
      ? null
      : undefined;
  const displayImmutableUrl = typeof raw.display_immutable_url === "string"
    ? raw.display_immutable_url
    : raw.display_immutable_url === null
      ? null
      : undefined;

  const variants = widenVariants(raw.variants);

  return {
    key: String(raw.key ?? ""),
    sha256: String(raw.sha256 ?? ""),
    size_bytes: Number(raw.size_bytes ?? 0),
    content_type: String(raw.content_type ?? "application/octet-stream"),
    visibility: (raw.visibility as AssetVisibility) ?? "public",
    immutable: raw.immutable === true,
    url,
    immutable_url: immutableUrl,
    cdn_url: cdnUrl,
    cdn_immutable_url: cdnImmutableUrl,
    sri: (raw.sri as string | null) ?? null,
    etag: String(raw.etag ?? ""),
    content_digest: String(raw.content_digest ?? ""),
    immutableUrl,
    cdnUrl,
    cdnImmutableUrl,
    size: Number(raw.size_bytes ?? 0),
    contentType: String(raw.content_type ?? "application/octet-stream"),
    contentSha256: String(raw.sha256 ?? ""),
    ...(widthPx !== undefined ? { width_px: widthPx } : {}),
    ...(heightPx !== undefined ? { height_px: heightPx } : {}),
    ...(blurhash !== undefined ? { blurhash } : {}),
    ...(variantSpecVersion !== undefined ? { variant_spec_version: variantSpecVersion } : {}),
    ...(displayUrl !== undefined ? { display_url: displayUrl } : {}),
    ...(displayImmutableUrl !== undefined ? { display_immutable_url: displayImmutableUrl } : {}),
    ...(variants !== undefined ? { variants } : {}),
    ...(raw.video && typeof raw.video === "object" ? { video: raw.video as AssetVideo } : {}),
    // v1.50 — pass-through caller metadata + image intrinsics. Gateway
    // omits non-image fields entirely for non-image uploads; we mirror
    // that by emitting `undefined` (omitted slot) rather than `null` for
    // fields the gateway didn't return. The exception is `metadata`,
    // which the gateway always returns (null if the caller supplied none).
    ...(raw.metadata !== undefined
      ? { metadata: raw.metadata as AssetRef["metadata"] }
      : {}),
    ...(raw.image_format !== undefined
      ? { image_format: raw.image_format as AssetRef["image_format"] }
      : {}),
    ...(raw.image_info !== undefined
      ? { image_info: raw.image_info as AssetRef["image_info"] }
      : {}),
    ...(raw.image_exif !== undefined
      ? { image_exif: raw.image_exif as AssetRef["image_exif"] }
      : {}),
    ...(raw.image_exif_policy !== undefined
      ? { image_exif_policy: raw.image_exif_policy as AssetRef["image_exif_policy"] }
      : {}),
    // v1.54 — asset shape-contract fields. Same omit-when-undefined pattern
    // as the v1.50 fields: legacy AssetRefs (uploaded before v1.54) won't
    // carry these and `<Run402Image>`'s schema-filter + placeholder logic
    // correctly handles their absence (falls through to `cdn_url` only +
    // skips strict-mode per the schema filter).
    ...(raw.blurhash_data_url !== undefined
      ? { blurhash_data_url: raw.blurhash_data_url as AssetRef["blurhash_data_url"] }
      : {}),
    ...(raw.asset_schema !== undefined
      ? { asset_schema: raw.asset_schema as AssetRef["asset_schema"] }
      : {}),
  };
}

/**
 * Values JSON would drop or rewrite on the way into the metadata header (a
 * non-finite number becomes `null`; a function, symbol or `undefined` inside
 * an array disappears or becomes `null`), so the gateway could never judge
 * what the caller passed. Every other rule (flat shape, string arrays, the
 * 4 KB cap) is the gateway's.
 */
function unencodableMetadataValue(metadata: unknown): string | null {
  if (metadata === null || typeof metadata !== "object") return null;
  for (const [key, value] of Object.entries(metadata as Record<string, unknown>)) {
    if (typeof value === "number" && !Number.isFinite(value)) return key;
    if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") return key;
  }
  return null;
}

/** Encode a metadata object as the URL-safe base64 UTF-8 JSON header value
 *  the gateway expects on `x-run402-asset-metadata`. */
function encodeMetadataHeader(metadata: unknown): string {
  const json = JSON.stringify(metadata);
  if (typeof Buffer !== "undefined") {
    return Buffer.from(json, "utf8").toString("base64url");
  }
  // Browser / older Node fallback (Node 22 has Buffer.base64url natively).
  // btoa works on Latin-1; use TextEncoder + manual base64url for safety.
  const utf8 = new TextEncoder().encode(json);
  let binary = "";
  for (let i = 0; i < utf8.byteLength; i++) binary += String.fromCharCode(utf8[i]!);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export const assets = {
  /** Open an upload a user's browser sends straight to storage (see `uploads.handler`). */
  createUpload,
  /** Fresh presigned URLs for an upload's missing (or named) parts. */
  renewUpload,
  /** An upload's state, with the parts storage already holds. */
  getUpload,
  /** Verify and finish an upload: `verifying`, then `completed` with the asset. */
  completeUpload,
  /** Abort an active upload and release its reserved quota. */
  abortUpload,
  /**
   * Upload bytes to the project's blob store and return the resolved AssetRef.
   *
   * Defaults: `visibility: "public"`, `immutable: true`. The mutable `url`
   * always serves the latest bytes for the key; the `immutableUrl` is
   * content-hashed and stable for SRI / long-TTL caching.
   *
   * The gateway runs the same activation sub-transaction the wallet apply
   * hero uses, so quota enforcement (402 on storage-tier overage),
   * per-unique-hash storage billing, and immutable-URL retention all match
   * deploy-time behavior.
   *
   * A refusal's `details.field` names what the helper sent, not the option
   * you wrote. `put` sends its options as request headers, so branch on:
   *
   * | Option       | `details.field`              | `code`                   |
   * | ------------ | ---------------------------- | ------------------------ |
   * | `metadata`   | `x-run402-asset-metadata`    | `INVALID_ASSET_METADATA` |
   * | `exifPolicy` | `x-run402-asset-exif-policy` | `INVALID_EXIF_POLICY`    |
   */
  async put(
    key: string,
    source: AssetPutSourceInput,
    opts: AssetPutOptions = {},
  ): Promise<AssetRef> {
    if (typeof key !== "string" || key === "") {
      // local-check: argument — key is the call's own required argument
      throw new Error("assets.put: key must be a non-empty string");
    }
    const bytes = normalizeSource(source);
    const contentType = opts.contentType ?? guessContentType(key);
    const visibility: AssetVisibility = opts.visibility ?? "public";
    const immutable = opts.immutable ?? true;

    // The gateway judges metadata and exifPolicy (INVALID_ASSET_METADATA /
    // INVALID_EXIF_POLICY); the helper only refuses what its header encoding
    // would silently change.
    const unencodable = unencodableMetadataValue(opts.metadata);
    if (unencodable !== null) {
      // local-check: sdk_normalization — the header's JSON encoding would drop or rewrite this value before the gateway saw it
      throw new Error(`INVALID_ASSET_METADATA: metadata.${unencodable} has a value JSON cannot carry`);
    }

    // Slice into a fresh ArrayBuffer so the fetch body is a `BufferSource`
    // (Uint8Array<ArrayBufferLike> stopped matching the DOM `BodyInit` union
    // when TS 5.7 made TypedArrays generic over their backing buffer).
    const buf = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;

    const headers: Record<string, string> = {
      Authorization: "Bearer " + config.SERVICE_KEY,
      "Content-Type": contentType,
      "x-run402-asset-key": key,
      "x-run402-asset-visibility": visibility,
      "x-run402-asset-immutable": immutable ? "true" : "false",
      // Always send exif-policy; gateway defaults to 'keep' when absent,
      // but explicit value makes the wire shape self-documenting.
      "x-run402-asset-exif-policy": String(opts.exifPolicy ?? "keep"),
    };
    if (opts.metadata !== undefined && opts.metadata !== null) {
      headers["x-run402-asset-metadata"] = encodeMetadataHeader(opts.metadata);
    }

    const res = await platformFetch(config.API_BASE + "/apply/v1/service-asset-put", {
      method: "POST",
      headers,
      body: buf,
    });
    if (!res.ok) {
      // gateway-refusal — the gateway's answer to this call, relayed as Run402ApiError
      throw await apiErrorFromResponse(res, "Asset put failed");
    }
    const raw = (await res.json()) as Record<string, unknown>;
    return widenAssetRef(raw);
  },

  /**
   * v1.50 — list blobs in the project's storage namespace.
   *
   * Defaults: `sort: 'key:asc'`, `limit: 100`. Supply `filter` to constrain
   * results to indexed predicates (uploadedBy, tag, format, isImage, plus
   * dimension ranges). The gateway judges sort and filter values: a bad one
   * throws `Run402ApiError` (`INVALID_SORT`, `INVALID_FILTER_KEY`,
   * `INVALID_FILTER_VALUE`).
   *
   * A refusal's `details.field` names the query parameter the helper sent,
   * not the option you wrote:
   *
   * | Option         | `details.field` | `code`                                        |
   * | -------------- | --------------- | --------------------------------------------- |
   * | `sort`         | `sort`          | `INVALID_SORT`                                |
   * | `filter.<key>` | `filter_<key>`  | `INVALID_FILTER_KEY`, `INVALID_FILTER_VALUE`  |
   *
   * So a negative `filter.min_width` is refused with
   * `details.field === "filter_min_width"`.
   *
   * Returns the rows in the order specified by `sort`, with a `next_cursor`
   * for keyset pagination, `has_more` (false on the last page) and `reset`
   * (true when the cursor sent was unusable, so this is the listing's first
   * page again). The cursor is opaque — pass it back as-is on the next call.
   */
  async list(opts: AssetsListOptions = {}): Promise<AssetsListResult> {
    const filter = opts.filter;
    if (filter !== undefined && filter !== null && (typeof filter !== "object" || Array.isArray(filter))) {
      // local-check: argument — the helper spreads filter into filter_<key> parameters, so it must be an object
      throw new Error("INVALID_FILTER_KEY: filter must be an object");
    }

    const params = new URLSearchParams();
    if (opts.prefix !== undefined && opts.prefix !== "") {
      params.set("prefix", opts.prefix);
    }
    if (opts.limit !== undefined) {
      params.set("limit", String(opts.limit));
    }
    if (opts.cursor !== undefined && opts.cursor !== "") {
      params.set("cursor", opts.cursor);
    }
    if (opts.sort !== undefined && opts.sort !== null && (opts.sort as string) !== "" && opts.sort !== "key:asc") {
      // Default omitted; anything else sent for the gateway to judge.
      params.set("sort", String(opts.sort));
    }
    if (filter) {
      for (const [k, v] of Object.entries(filter)) {
        if (v === undefined) continue;
        params.set(`filter_${k}`, String(v));
      }
    }

    const url =
      storageBase() +
      "/blobs" +
      (params.toString() ? "?" + params.toString() : "");
    const res = await platformFetch(url, {
      method: "GET",
      headers: serviceKeyHeaders(),
    });
    if (!res.ok) {
      // gateway-refusal — the gateway's answer to this call, relayed as Run402ApiError
      throw await apiErrorFromResponse(res, "Asset list failed");
    }
    const json = (await res.json()) as {
      blobs: Array<Record<string, unknown>>;
      next_cursor: string | null;
      has_more?: boolean;
      reset?: boolean;
    };
    return {
      blobs: json.blobs.map((row) => ({
        key: String(row.key),
        size_bytes: Number(row.size_bytes ?? 0),
        content_type: (row.content_type as string | null) ?? null,
        sha256: (row.sha256 as string | null) ?? null,
        visibility: (row.visibility as AssetVisibility) ?? "public",
        immutable_suffix: (row.immutable_suffix as string | null) ?? null,
        created_at: String(row.created_at),
        updated_at: String(row.updated_at),
        metadata:
          (row.metadata as Record<string, string | number | boolean | string[]> | null) ??
          null,
        width_px: (row.width_px as number | null) ?? null,
        height_px: (row.height_px as number | null) ?? null,
        blurhash: (row.blurhash as string | null) ?? null,
        image_format: (row.image_format as string | null) ?? null,
        image_info: (row.image_info as ImageInfo | null) ?? null,
        image_exif: (row.image_exif as Record<string, unknown> | null) ?? null,
        image_exif_policy:
          (row.image_exif_policy as "keep" | "strip" | null) ?? null,
        ...listRowUrls(row),
      })),
      next_cursor: json.next_cursor,
      // A gateway that sends neither: more is what a cursor says, and nothing restarted
      has_more: typeof json.has_more === "boolean" ? json.has_more : json.next_cursor !== null,
      reset: json.reset === true,
    };
  },

  /**
   * Delete a blob by key from the function's own project.
   *
   * Calls `DELETE /projects/v1/:project_id/storage/blob/:key` with the service key, the same
   * route as the owner-side `r.assets.rm`. The gateway removes the key,
   * revokes its immutable URLs (the source's and every image variant's),
   * queues a CDN invalidation of the mutable URL for a public key, and
   * revokes the key's unexpired signed URLs at the edge, so they answer 403
   * within a minute (`signed_url_revocation`). The content bytes are reaped
   * by the platform once nothing references them.
   *
   * Throws when the key does not exist (`Asset delete failed (404)`).
   */
  async delete(key: string): Promise<AssetDeleteResult> {
    if (typeof key !== "string" || key === "") {
      // local-check: argument — key is the call's own required argument, and it builds the request path
      throw new Error("assets.delete: key must be a non-empty string");
    }
    const res = await platformFetch(
      storageBase() + "/blob/" + key.split("/").map(encodeURIComponent).join("/"),
      {
        method: "DELETE",
        headers: serviceKeyHeaders(),
      },
    );
    if (!res.ok) {
      // gateway-refusal — the gateway's answer to this call, relayed as Run402ApiError
      throw await apiErrorFromResponse(res, "Asset delete failed");
    }
    const raw = (await res.json()) as Record<string, unknown>;
    const inv = raw.cache_invalidation as Record<string, unknown> | null | undefined;
    const revocation = raw.signed_url_revocation as Record<string, unknown> | null | undefined;
    return {
      deleted: raw.deleted === true,
      key: String(raw.key ?? key),
      revoked_immutable_refs: Number(raw.revoked_immutable_refs ?? 0),
      cache_invalidation: inv
        ? {
            status: inv.status === "submitted" ? "submitted" : "queued",
            paths: Array.isArray(inv.paths) ? inv.paths.map(String) : [],
            invalidation_id: (inv.invalidation_id as string | null) ?? null,
          }
        : null,
      signed_url_revocation: revocation
        ? { status: revocation.status === "submitted" ? "submitted" : "queued" }
        : null,
    };
  },

  /**
   * Mint a time-boxed signed GET URL for a key in the function's own
   * project: the way to deliver a private key, whose `AssetRef` URL fields
   * are all `null`.
   *
   * Calls `POST /projects/v1/:project_id/storage/blob/:key/sign` with the service key, the same
   * route as the owner-side `r.assets.sign`. Pass `variant` to sign one of
   * an image's encoded variants (`thumb` / `medium` / `large` WebP, or a
   * HEIC source's `display_jpeg`), or one of a prepared video's outputs
   * (`video_web`, `video_poster`, `video_transcript`, the stills manifest
   * `video_stills`, or one still as `video_still` with its `index`; see
   * `AssetRef.video`), instead of the original; the URL then answers with that
   * object's own content type. `ttl_seconds` is 60 to
   * 604800 (7 days), default 3600; the gateway judges both, and a bad one
   * throws `Run402ApiError` with `details.field`.
   *
   * On Run402 Cloud the URL is a CloudFront link signed for that one object:
   * use it as is (any change to it answers 403). Any origin can read it
   * (`Access-Control-Allow-Origin: *`, so WebGL textures and canvas work),
   * it answers `Range` with 206, members viewing the same key share the edge
   * cache, and it stops working within a minute of the key being deleted or
   * overwritten.
   *
   * Throws when the key does not exist, or when the key has no such variant or
   * still (`Asset sign failed (404): RESOURCE_NOT_FOUND: …`). For several URLs at
   * once (a srcset, a page of photos) use `assets.signMany`, one request.
   *
   * @example
   *   const { signed_url } = await assets.sign(row.report_key, { ttl_seconds: 600 });
   */
  async sign(key: string, opts: AssetSignOptions = {}): Promise<AssetSignResult> {
    if (typeof key !== "string" || key === "") {
      // local-check: argument — key is the call's own required argument, and it builds the request path
      throw new Error("assets.sign: key must be a non-empty string");
    }
    const body: Record<string, unknown> = {};
    if (opts.ttl_seconds !== undefined) body.ttl_seconds = opts.ttl_seconds;
    if (opts.variant !== undefined) body.variant = opts.variant;
    if (opts.index !== undefined) body.index = opts.index;
    const res = await platformFetch(
      storageBase() + "/blob/" + key.split("/").map(encodeURIComponent).join("/") + "/sign",
      {
        method: "POST",
        headers: { ...serviceKeyHeaders(), "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!res.ok) {
      // gateway-refusal — the gateway's answer (a bad ttl_seconds or variant included), relayed as Run402ApiError
      throw await apiErrorFromResponse(res, "Asset sign failed");
    }
    const raw = (await res.json()) as Record<string, unknown>;
    return {
      signed_url: String(raw.signed_url),
      expires_at: String(raw.expires_at),
      expires_in: Number(raw.expires_in),
      ...(typeof raw.variant === "string" ? { variant: raw.variant as AssetSignVariant } : {}),
      ...(typeof raw.index === "number" ? { index: raw.index } : {}),
    };
  },

  /**
   * Mint signed GET URLs for many keys and variants in one request: the way
   * to deliver a page of private images without one round trip per URL.
   *
   * Calls `POST /projects/v1/:project_id/storage/blobs/sign` with the service key. Each item is a
   * `key`, an optional `variant`, and an `index` with `video_still` (one
   * still of a prepared video); the result's `items` answer them in
   * order, each with `signed_url`, or with `error` (`RESOURCE_NOT_FOUND`,
   * `details.available` for a missing variant) when the project lacks that
   * key or variant, so one stale row does not fail the page. One
   * `ttl_seconds` (60 to 604800, default 3600) covers every URL. 1 to 1000
   * items; the gateway judges the items and the TTL, and a bad one throws
   * `Run402ApiError` naming the field (`items[3].variant`). Each URL is the
   * same CDN link `assets.sign` returns.
   *
   * @example
   *   const ref = assets.fromRef(row.photo);
   *   const { items } = await assets.signMany([
   *     { key: ref.key, variant: "thumb" },
   *     { key: ref.key, variant: "medium" },
   *   ]);
   *   const [thumb, medium] = items.map((i) => i.signed_url);
   */
  async signMany(items: readonly AssetSignManyRequestItem[], opts: AssetSignManyOptions = {}): Promise<AssetSignManyResult> {
    if (!Array.isArray(items)) {
      // local-check: argument — items is the call's own argument, and it must be an array
      throw new Error(`assets.signMany: items must be an array of 1 to ${ASSET_SIGN_MANY_MAX_ITEMS} entries`);
    }
    const body: Record<string, unknown> = { items };
    if (opts.ttl_seconds !== undefined) body.ttl_seconds = opts.ttl_seconds;
    const res = await platformFetch(storageBase() + "/blobs/sign", {
      method: "POST",
      headers: { ...serviceKeyHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      // gateway-refusal — the gateway's answer (a bad item count, item, variant or ttl_seconds included), relayed as Run402ApiError
      throw await apiErrorFromResponse(res, "Asset sign failed");
    }
    const raw = (await res.json()) as Record<string, unknown>;
    const rawItems = Array.isArray(raw.items) ? (raw.items as Array<Record<string, unknown>>) : [];
    return {
      items: rawItems.map((r): AssetSignManyItem => {
        const echo = {
          key: String(r.key),
          ...(typeof r.variant === "string" ? { variant: r.variant as AssetSignVariant } : {}),
          ...(typeof r.index === "number" ? { index: r.index } : {}),
        };
        if (typeof r.signed_url === "string") return { ...echo, signed_url: r.signed_url };
        const err = (r.error ?? {}) as Record<string, unknown>;
        return {
          ...echo,
          error: {
            code: String(err.code ?? "UNKNOWN"),
            message: String(err.message ?? "not signed"),
            ...(err.details && typeof err.details === "object" ? { details: err.details as Record<string, unknown> } : {}),
          },
        };
      }),
      expires_at: String(raw.expires_at),
      expires_in: Number(raw.expires_in),
    };
  },

  /**
   * Re-hydrate a stored `AssetRef` value (e.g., a JSONB column read out of
   * the user's database) back into the SDK's `AssetRef` shape — including
   * the camelCase aliases (`cdnUrl`, `immutableUrl`, etc.) and the variant
   * map. Purely local — no network round-trip — so it's safe to call in
   * SSR-cacheable render paths.
   *
   * Why this exists: the recommended way to persist an asset reference is
   * to store the full `AssetRef` returned by `r.assets.put(...)` as a
   * JSONB column. That preserves the variant SHAs + immutable URLs that
   * the gateway computed at upload time (these can't be re-derived from
   * `(source_sha, key)` alone — each variant has its own content hash).
   * Reading the column back gives you a `Record<string, unknown>`; pass
   * it to `fromRef()` to get a typed `AssetRef` you can hand to
   * `<Image>` / `<picture>` / `<img>` directly.
   *
   * Tolerant of partial inputs: if the persisted blob predates v1.49
   * variants, the returned `AssetRef.variants` / `width_px` / etc. fields
   * are simply absent (not synthesized). Mutable URLs (`url`, `cdn_url`)
   * remain stable across re-uploads to the same key; immutable URLs
   * remain stable across re-uploads of the same bytes — so persisted
   * `AssetRef` blobs continue serving correctly even if the underlying
   * key's bytes change.
   *
   * Throws when the input is null/undefined or not a plain object.
   *
   * @example
   *   // Postgres row: SELECT hero_asset FROM sections WHERE id = $1
   *   const row = await db.query(...);
   *   const hero = r.assets.fromRef(row.hero_asset);
   *   // hero.cdnUrl, hero.variants.large?.cdn_url, hero.blurhash, ...
   */
  fromRef(raw: unknown): AssetRef {
    if (raw === null || raw === undefined) {
      // local-check: argument — the stored ref is the call's own required argument
      throw new Error("assets.fromRef: input is null/undefined");
    }
    if (typeof raw !== "object" || Array.isArray(raw)) {
      // local-check: argument — the helper reads the stored ref's fields, so it must be a plain object
      throw new Error("assets.fromRef: input must be a plain object");
    }
    return widenAssetRef(raw as Record<string, unknown>);
  },
};

// ---------------------------------------------------------------------------
// v1.50 — assets.list types + validators.
// ---------------------------------------------------------------------------

export type AssetsListSort = "key:asc" | "createdAt:asc" | "createdAt:desc";

export interface AssetsListFilter {
  uploaded_by?: string;
  tag?: string;
  format?: string;
  is_image?: boolean;
  min_width?: number;
  max_width?: number;
  min_height?: number;
  max_height?: number;
}

export interface AssetsListOptions {
  prefix?: string;
  limit?: number;
  cursor?: string;
  sort?: AssetsListSort;
  filter?: AssetsListFilter;
}

export interface AssetListRow {
  key: string;
  size_bytes: number;
  content_type: string | null;
  sha256: string | null;
  visibility: AssetVisibility;
  immutable_suffix: string | null;
  created_at: string;
  updated_at: string;
  metadata: Record<string, string | number | boolean | string[]> | null;
  width_px: number | null;
  height_px: number | null;
  blurhash: string | null;
  image_format: string | null;
  image_info: ImageInfo | null;
  image_exif: Record<string, unknown> | null;
  image_exif_policy: "keep" | "strip" | null;

  // URL fields, built by the gateway with the same rule as the AssetRef
  // `put` returns, so a listed key reports the URLs its upload returned.
  // Public URL fields are `null` for private keys.

  /** `true` when the key has a content-hashed immutable URL. */
  immutable?: boolean;
  url?: string | null;
  immutable_url?: string | null;
  cdn_url?: string | null;
  cdn_immutable_url?: string | null;
  /** Present for image sources with encoded variants. */
  variant_spec_version?: string;
  /** Browser-renderable URL (the JPEG transcode for HEIC sources). */
  display_url?: string | null;
  display_immutable_url?: string | null;
  /** Encoded image variants, keyed by kind. Absent for non-images. */
  variants?: AssetRef["variants"];
  blurhash_data_url?: string | null;
  asset_schema?: "v1.49" | "v1.50" | "v1.54" | null;
  /** A video run402 prepared, as on `AssetRef.video`. Absent until it is prepared. */
  video?: AssetVideo;
}

/** The encoded image variants `assets.sign` can sign, as `AssetVariant.kind`. */
export const ASSET_VARIANT_KINDS = ["thumb", "medium", "large", "display_jpeg"] as const;

/**
 * A prepared video's outputs, signed through the source key like a variant.
 * `video_still` is one still, signed with its `index`; the others are one file each.
 */
export const ASSET_VIDEO_OUTPUT_KINDS = ["video_web", "video_poster", "video_transcript", "video_stills", "video_still"] as const;
export type AssetVideoOutputKind = (typeof ASSET_VIDEO_OUTPUT_KINDS)[number];

/** Everything `assets.sign` / `assets.signMany` can name as `variant`. */
export const ASSET_SIGN_VARIANTS = [...ASSET_VARIANT_KINDS, ...ASSET_VIDEO_OUTPUT_KINDS] as const;
export type AssetSignVariant = AssetVariant["kind"] | AssetVideoOutputKind;

/** One output of a prepared video (asset-video-processing). */
export interface AssetVideoOutput {
  kind: Exclude<AssetVideoOutputKind, "video_still">;
  content_type: string;
  size_bytes: number;
  sha256: string;
}

/** `AssetRef.video`: an uploaded video run402 prepared. */
export interface AssetVideo {
  spec_version: string;
  duration_seconds: number;
  width: number;
  height: number;
  /** H.264/AAC MP4, faststart, square pixels, long side ≤ 1280 px. */
  web: AssetVideoOutput;
  /** A JPEG frame at the web copy's size. */
  poster: AssetVideoOutput;
  /** `run402.transcript.v1` JSON in the spoken language; null when not declared. */
  transcript: AssetVideoOutput | null;
  /**
   * A sharp still of each moment the camera rested; null when not declared.
   * The manifest (`video_stills`) is `run402.stills.v1` JSON: `{ width, height,
   * scale, stills: [{ index, start_seconds, end_seconds, sharpest_seconds,
   * frames_stacked, width, height }] }`. Sign still `i` (0 to `count - 1`) as
   * `{ variant: "video_still", index: i }`, an `image/jpeg`.
   */
  stills: { count: number; manifest: AssetVideoOutput } | null;
}

/** Options for `assets.sign(key, opts)`. */
export interface AssetSignOptions {
  /** URL lifetime in seconds, 60 to 604800 (7 days). Server default 3600. */
  ttl_seconds?: number;
  /** Sign this encoded variant, or a prepared video's output, instead of the original. */
  variant?: AssetSignVariant;
  /** With `variant: "video_still"` only: which still, 0 to `AssetRef.video.stills.count - 1`. */
  index?: number;
}

/** Result of `assets.sign(key, opts)`. */
export interface AssetSignResult {
  signed_url: string;
  expires_at: string;
  expires_in: number;
  /** The variant signed; absent when the original was. */
  variant?: AssetSignVariant;
  /** The still signed, with `variant: "video_still"`. */
  index?: number;
}

/** Most items one `assets.signMany` call may carry. */
export const ASSET_SIGN_MANY_MAX_ITEMS = 1000;

/** One URL to mint with `assets.signMany`: the original of `key`, or one
 *  of its encoded variants. */
export interface AssetSignManyRequestItem {
  key: string;
  variant?: AssetSignVariant;
  /** With `variant: "video_still"` only: which still. */
  index?: number;
}

/** Options for `assets.signMany(items, opts)`. */
export interface AssetSignManyOptions {
  /** Lifetime of every URL in seconds, 60 to 604800 (7 days). Server default 3600. */
  ttl_seconds?: number;
}

/** Why one `assets.signMany` item was not signed. */
export interface AssetSignItemError {
  /** `RESOURCE_NOT_FOUND` when the project has no such key or variant. */
  code: string;
  message: string;
  /** `{ field: "key" }`, `{ field: "variant", variant, available }`, or for a
   *  missing still `{ field: "index", variant: "video_still", index, still_count, available }`. */
  details?: Record<string, unknown>;
}

/** One answer of `assets.signMany`, in request order: `signed_url` or `error`. */
export type AssetSignManyItem =
  | { key: string; variant?: AssetSignVariant; index?: number; signed_url: string; error?: undefined }
  | { key: string; variant?: AssetSignVariant; index?: number; signed_url?: undefined; error: AssetSignItemError };

/** Result of `assets.signMany(items, opts)`. */
export interface AssetSignManyResult {
  items: AssetSignManyItem[];
  expires_at: string;
  expires_in: number;
}

/** Result of `assets.delete(key)`. */
export interface AssetDeleteResult {
  deleted: boolean;
  key: string;
  /** Immutable URLs revoked: the source's plus each image variant's. */
  revoked_immutable_refs: number;
  /** CDN invalidation of the mutable URL; `null` for a private key. */
  cache_invalidation: {
    status: "submitted" | "queued";
    paths: string[];
    invalidation_id: string | null;
  } | null;
  /** Edge revocation of the key's unexpired signed URLs: `submitted` (the
   *  links answer 403 within seconds) or `queued` (the platform retries
   *  every minute); `null` when no signed URL was outstanding. */
  signed_url_revocation: { status: "submitted" | "queued" } | null;
}

/** URL fields of a list row, omitted when the gateway did not send them. */
function listRowUrls(row: Record<string, unknown>): Partial<AssetListRow> {
  const out: Partial<AssetListRow> = {};
  if (typeof row.immutable === "boolean") out.immutable = row.immutable;
  for (const field of [
    "url",
    "immutable_url",
    "cdn_url",
    "cdn_immutable_url",
    "display_url",
    "display_immutable_url",
    "blurhash_data_url",
  ] as const) {
    if (row[field] !== undefined) out[field] = (row[field] as string | null) ?? null;
  }
  if (typeof row.variant_spec_version === "string") {
    out.variant_spec_version = row.variant_spec_version;
  }
  const variants = widenVariants(row.variants);
  if (variants !== undefined) out.variants = variants;
  if (row.asset_schema !== undefined) {
    out.asset_schema = row.asset_schema as AssetListRow["asset_schema"];
  }
  if (row.video && typeof row.video === "object") out.video = row.video as AssetVideo;
  return out;
}

export interface AssetsListResult {
  blobs: AssetListRow[];
  next_cursor: string | null;
  /** False on the last page. */
  has_more: boolean;
  /** True when the cursor sent was unusable (another sort's, or malformed): this is the listing's first page again. */
  reset: boolean;
}
