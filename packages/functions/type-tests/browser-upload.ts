// Compile-only: `npm run lint:functions` type-checks this file, and an unused @ts-expect-error fails it.
import { uploadFile, type UploadError, type UploadOptions, type UploadProgress, type UploadedAsset } from "../browser/upload.js";

declare const picked: File;
declare const fromDisk: Blob;

// A page: a File, a path endpoint, progress.
export async function inAPage(): Promise<UploadedAsset> {
  return uploadFile(picked, { endpoint: "/api/uploads", onProgress: (p: UploadProgress) => void p.fraction });
}

// Node: a Blob with a name, an absolute endpoint and a header.
export const inNode: UploadOptions = { endpoint: "https://app.example/api/uploads", name: "copy.zip", headers: { Authorization: "Bearer t" } };
export const sent: Promise<UploadedAsset> = uploadFile(fromDisk, inNode);

export function why(err: UploadError): string | undefined {
  return err.code;
}

// @ts-expect-error endpoint is required
export const noEndpoint = uploadFile(picked, { name: "x" });
