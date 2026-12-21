// Declarations for `browser/upload.js`, the client half of run402's delegated uploads: in a page, and in Node 18+.
// `type-tests/browser-upload.ts` holds them to the module's documented calls.

/** How far an upload has gone, reported after each part. */
export interface UploadProgress {
  upload_id: string;
  bytes_done: number;
  size: number;
  /** `bytes_done / size`, from 0 to 1. */
  fraction: number;
}

export interface UploadOptions {
  /** Where the app serves `uploads.handler(...)`: a path in a page, an absolute URL in Node. */
  endpoint: string;
  /** The file's name, sent to the handler (whose `authorize` often builds the key from it). Defaults to `file.name`;
   *  required for a Blob, which has none (such as one from `fs.openAsBlob`). */
  name?: string;
  /** Parts sent at once. Default 4. */
  concurrency?: number;
  onProgress?: (progress: UploadProgress) => void;
  /** Stops sending; the upload stays resumable. */
  signal?: AbortSignal;
  /** Extra headers on the calls to the handler (never on the part PUTs), e.g. `Authorization`. */
  headers?: Record<string, string>;
  /** Default `"same-origin"`. */
  credentials?: RequestCredentials;
  /** The first retry's wait in ms, doubling up to 30 s, for a part and for a handler call refused with a 503 that says to retry
   *  (never shorter than the `Retry-After` it gives). Default 1000. */
  retryBaseMs?: number;
  /** The first verification poll's wait in ms. Default 2000. */
  pollMs?: number;
  /** Where `fetch`, `indexedDB` and `navigator` come from. Default `globalThis`; tests pass fakes. */
  env?: Partial<Pick<typeof globalThis, "fetch" | "indexedDB" | "navigator" | "addEventListener">>;
}

/** The stored asset `uploadFile` resolves to: the handler's `AssetRef` (`import type { AssetRef } from "@run402/functions"`). */
export interface UploadedAsset {
  key: string;
  sha256: string;
  size_bytes: number;
  content_type: string;
  [field: string]: unknown;
}

/**
 * Why an upload failed. `code` is `"invalid_options"` (before any request), `"aborted"` (the signal), `"part_failed"` (a part
 * refused eight times), `"upload_failed"` (with `upload`, the server's verdict), or the handler's own code with `status`
 * (`"QUOTA_EXCEEDED"`, `"UPLOAD_REFUSED"`, `"AUTH_REQUIRED"`, …). A 503 that says to retry (`"PROJECT_WRITES_PAUSED"`) rejects only
 * once eight tries have met it.
 */
export interface UploadError extends Error {
  code?: string;
  status?: number;
  /** The handler's `Retry-After` header, when it sent one. */
  retry_after?: string;
  details?: Record<string, unknown>;
  next_actions?: unknown[];
  upload?: Record<string, unknown>;
}

/** Sends `file` through the handler at `endpoint`, straight to storage, and resolves to the stored asset. */
export function uploadFile(file: Blob, options: UploadOptions): Promise<UploadedAsset>;

declare const _default: { uploadFile: typeof uploadFile };
export default _default;
