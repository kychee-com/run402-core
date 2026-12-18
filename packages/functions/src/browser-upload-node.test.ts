// `browser/upload.js` in Node, with nothing faked but the far end: Node's own `fetch`, a file-backed Blob from
// `fs.openAsBlob`, and a local HTTP server playing the app's `uploads.handler` and the storage behind the part URLs.
// Like run402's part URLs, the storage's sign a part's length only: no Content-Type.
import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { uploadFile, type UploadError } from "../browser/upload.js";

const PART = 8 * 1024 * 1024;
const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const TOKEN = "Bearer run-token";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run402-upload-node-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

interface Far {
  url: string;
  puts: Map<number, number>;
  opened: Array<Record<string, unknown>>;
  close: () => Promise<void>;
}

/** The handler and the storage, on one local server. `refuse` makes the storage answer 403 to every PUT. */
async function farEnd(opts: { refuse?: boolean } = {}): Promise<Far> {
  const puts = new Map<number, number>();
  const opened: Array<Record<string, unknown>> = [];
  let state: Record<string, unknown> & { parts_done: number[] } = { parts_done: [] };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url ?? "/", "http://local");
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (url.pathname.startsWith("/storage/")) {
      const n = Number(url.pathname.split("/")[2]);
      puts.set(n, (puts.get(n) ?? 0) + 1);
      if (opts.refuse) {
        res.writeHead(403);
        res.end("<Error><Code>SignatureDoesNotMatch</Code></Error>");
        return;
      }
      if (!state.parts_done.includes(n)) state.parts_done.push(n);
      res.writeHead(200, { etag: `"${n}"` });
      res.end();
      return;
    }
    if (req.headers.authorization !== TOKEN) return send(401, { code: "AUTH_REQUIRED", message: "Sign in to upload" });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const partsFor = (numbers: number[]) => numbers.map((n) => {
      const size = Number(state.size_bytes);
      const start = (n - 1) * PART;
      return { part_number: n, url: `${base}/storage/${n}`, byte_start: start, byte_end: Math.min(size, start + PART) - 1 };
    });
    if (req.method === "POST" && url.pathname === "/api/uploads") {
      const file = JSON.parse(body.toString()) as { name?: unknown; size: number; type: string };
      opened.push(file);
      if (typeof file.name !== "string") return send(400, { code: "VALIDATION_FAILED", message: "Send { name, size, type } for the file" });
      const single = file.size <= PART;
      const count = single ? 1 : Math.ceil(file.size / PART);
      state = {
        upload_id: ID, status: "active", mode: single ? "single" : "multipart", size_bytes: file.size,
        content_type: "application/zip", part_size_bytes: single ? file.size : PART, part_count: count, parts_done: [],
      };
      return send(201, { ...state, parts: partsFor(Array.from({ length: count }, (_, i) => i + 1)) });
    }
    if (req.method === "POST" && url.pathname === `/api/uploads/${ID}/urls`) {
      const wanted = (JSON.parse(body.toString() || "{}") as { part_numbers?: number[] }).part_numbers ?? [];
      return send(200, { ...state, parts: partsFor(wanted) });
    }
    if (req.method === "POST" && url.pathname === `/api/uploads/${ID}/complete`) {
      state = { ...state, status: "completed", asset: { key: "copies/c1/x.zip", size_bytes: state.size_bytes } };
      return send(200, state);
    }
    if (req.method === "GET" && url.pathname === `/api/uploads/${ID}`) return send(200, state);
    return send(405, { code: "METHOD_NOT_ALLOWED", message: "Not an upload action" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/uploads`,
    puts,
    opened,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

async function fileOf(size: number): Promise<Blob> {
  const at = path.join(dir, `f-${size}.bin`);
  fs.writeFileSync(at, Buffer.alloc(size, 7));
  return fs.openAsBlob(at);
}

describe("browser/upload.js in Node", () => {
  it("sends a 7 MB file as one PUT, and resolves to the asset", async () => {
    const far = await farEnd();
    try {
      const asset = await uploadFile(await fileOf(7_000_000), { endpoint: far.url, name: "copy.zip", headers: { Authorization: TOKEN } });
      assert.deepEqual(asset, { key: "copies/c1/x.zip", size_bytes: 7_000_000 });
      assert.deepEqual([...far.puts], [[1, 1]]);
      assert.equal(far.opened[0].name, "copy.zip");
    } finally { await far.close(); }
  });

  it("sends a 20 MB file in three parts", async () => {
    const far = await farEnd();
    try {
      await uploadFile(await fileOf(20_000_000), { endpoint: far.url, name: "copy.zip", headers: { Authorization: TOKEN } });
      assert.deepEqual([...far.puts].sort(), [[1, 1], [2, 1], [3, 1]]);
    } finally { await far.close(); }
  });

  it("gives up with part_failed after eight PUTs of a part the storage keeps refusing", async () => {
    const far = await farEnd({ refuse: true });
    try {
      await assert.rejects(
        uploadFile(await fileOf(7_000_000), { endpoint: far.url, name: "copy.zip", headers: { Authorization: TOKEN }, retryBaseMs: 1 }),
        (err: UploadError) => err.code === "part_failed",
      );
      assert.deepEqual([...far.puts], [[1, 8]]);
    } finally { await far.close(); }
  });

  it("refuses a Blob with no name and no name option, before any request", async () => {
    const far = await farEnd();
    try {
      await assert.rejects(
        uploadFile(await fileOf(1000), { endpoint: far.url, headers: { Authorization: TOKEN } }),
        (err: UploadError) => err.code === "invalid_options" && /name/.test(err.message),
      );
      assert.equal(far.opened.length, 0);
    } finally { await far.close(); }
  });
});
