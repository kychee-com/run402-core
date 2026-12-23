import { describe, it, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";

// Mock config before importing db
mock.module("./config.js", {
  namedExports: {
    config: {
      API_BASE: "https://test.run402.com",
      PROJECT_ID: "prj_test",
      SERVICE_KEY: "sk_test",
      ANON_KEY: "anon_test",
      JWT_SECRET: "secret",
    },
  },
});

const { db, adminDb, R402DbError } = await import("./db.js");

// Capture the error a thrown async fn produces, for multi-property assertions.
async function catchThrown(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  throw new Error("expected the call to throw, but it resolved");
}

function makeRequest(authorization?: string): Request {
  const headers: Record<string, string> = {};
  if (authorization) headers.authorization = authorization;
  return new Request("https://fn.localhost/", { method: "POST", headers });
}

describe("adminDb().from() — BYPASSRLS via /projects/v1/:project_id/rest", () => {
  let lastFetchUrl: string;
  let lastFetchOpts: RequestInit;

  beforeEach(() => {
    lastFetchUrl = "";
    lastFetchOpts = {};
    mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
      lastFetchUrl = url;
      lastFetchOpts = opts;
      return new Response(JSON.stringify([{ id: 1 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
  });

  it("posts to /projects/v1/:project_id/rest/<table> with service_key in both apikey and Authorization", async () => {
    await adminDb().from("users").select();
    assert.equal(lastFetchUrl, "https://test.run402.com/projects/v1/prj_test/rest/users?select=*");
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.apikey, "sk_test");
    assert.equal(headers.Authorization, "Bearer sk_test");
    assert.match(headers["Run402-Client"]!, /^surface="function"/);
  });

  it("names the function in Run402-Client", async () => {
    const saved = process.env.RUN402_FUNCTION_NAME;
    process.env.RUN402_FUNCTION_NAME = "nightly";
    try {
      await adminDb().from("users").select();
      assert.equal((lastFetchOpts.headers as Record<string, string>)["Run402-Client"], 'surface="function", function="nightly"');
    } finally {
      if (saved === undefined) delete process.env.RUN402_FUNCTION_NAME; else process.env.RUN402_FUNCTION_NAME = saved;
    }
  });

  it("supports insert/update/delete", async () => {
    await adminDb().from("users").insert({ name: "Alice" });
    assert.equal(lastFetchOpts.method, "POST");
    assert.equal(lastFetchOpts.body, JSON.stringify([{ name: "Alice" }]));

    await adminDb().from("users").update({ name: "Bob" }).eq("id", 1);
    assert.equal(lastFetchOpts.method, "PATCH");

    await adminDb().from("users").delete().eq("id", 1);
    assert.equal(lastFetchOpts.method, "DELETE");
  });

  it("rejects on a non-retryable non-ok response", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response("nope", { status: 500 }),
    );
    await assert.rejects(
      async () => { await adminDb().from("users").select(); },
      (err: Error) => err.message.includes("PostgREST error (500)"),
    );
  });

  it("retries a schema-cache 404 (empty body) then resolves", async () => {
    // A freshly-created table 404s with an empty `{}` body until PostgREST
    // finishes reloading its schema cache. The client must ride that out.
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      calls++;
      if (calls === 1) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify([{ id: 1 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const rows = await adminDb().from("users").select();
    assert.equal(calls, 2);
    assert.deepEqual(rows, [{ id: 1 }]);
  });
});

describe("adminDb().sql() — SQL bypass", () => {
  it("posts to /projects/v1/:project_id/sql with Bearer service_key", async () => {
    let capturedUrl = "";
    let capturedOpts: RequestInit = {};
    mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
      capturedUrl = url;
      capturedOpts = opts;
      return new Response(JSON.stringify({ status: "ok", schema: "p0001", rows: [{ count: 5 }], row_count: 1, fields: [] }), { status: 200 });
    });

    await adminDb().sql("SELECT * FROM users WHERE id = $1", ["abc"]);
    assert.equal(capturedUrl, "https://test.run402.com/projects/v1/prj_test/sql");
    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer sk_test");
    assert.match(headers["Run402-Client"]!, /^surface="function"/);
    assert.equal(headers["Content-Type"], "application/json");
    assert.equal(
      capturedOpts.body,
      JSON.stringify({ sql: "SELECT * FROM users WHERE id = $1", params: ["abc"] }),
    );
  });

  it("sends SQL without params as text/plain", async () => {
    let capturedOpts: RequestInit = {};
    mock.method(globalThis, "fetch", async (_url: string, opts: RequestInit) => {
      capturedOpts = opts;
      return new Response(
        JSON.stringify({ status: "ok", schema: "p0001", rows: [], row_count: 0, fields: [] }),
        { status: 200 },
      );
    });

    await adminDb().sql("SELECT count(*) FROM users");
    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers["Content-Type"], "text/plain");
    assert.equal(capturedOpts.body, "SELECT count(*) FROM users");
  });

  it("sends SQL with an EMPTY params array as text/plain too (no binding)", async () => {
    let capturedOpts: RequestInit = {};
    mock.method(globalThis, "fetch", async (_url: string, opts: RequestInit) => {
      capturedOpts = opts;
      return new Response(
        JSON.stringify({ status: "ok", schema: "p0001", rows: [], row_count: 0, fields: [] }),
        { status: 200 },
      );
    });

    await adminDb().sql("SELECT count(*) FROM users", []);
    const headers = capturedOpts.headers as Record<string, string>;
    assert.equal(headers["Content-Type"], "text/plain");
    assert.equal(capturedOpts.body, "SELECT count(*) FROM users");
  });
});

// `adminDb().sql()` resolves the gateway ENVELOPE, never a bare row array. A
// 2xx whose body is not `{ rows: [...] }` is a contract violation and throws
// R402_DB_SQL_RESULT_SHAPE instead of resolving to something a caller would
// silently iterate as "empty".
describe("adminDb().sql() — result envelope + R402_DB_SQL_RESULT_SHAPE", () => {
  it("passes the envelope through verbatim: rows / row_count / fields destructure", async () => {
    const envelope = {
      status: "ok",
      schema: "p0005",
      rows: [{ id: 7, name: "a" }, { id: 8, name: "b" }],
      row_count: 2,
      fields: [
        { name: "id", type: "int4" },
        { name: "name", type: "text" },
      ],
    };
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify(envelope), { status: 200 }),
    );
    const result = await adminDb().sql("UPDATE t SET x = 1 RETURNING id, name");
    assert.deepEqual(result, envelope);
    const { rows, row_count } = result;
    assert.deepEqual(rows, envelope.rows);
    assert.equal(row_count, 2);
    assert.ok(!Array.isArray(result), "result is the envelope object, not a bare array");
  });

  it("200 with a bare JSON array → throws R402_DB_SQL_RESULT_SHAPE", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify([{ id: 1 }, { id: 2 }]), { status: 200 }),
    );
    const err = (await catchThrown(() => adminDb().sql("SELECT 1"))) as InstanceType<
      typeof R402DbError
    >;
    assert.ok(err instanceof R402DbError, "is R402DbError");
    assert.equal(err.name, "R402DbError");
    assert.equal(err.code, "R402_DB_SQL_RESULT_SHAPE");
    assert.equal(err.status, 200);
    assert.equal(
      err.message,
      "SQL result shape (200): expected envelope { rows: [...] }, got array(length=2)",
    );
    assert.equal(err.remote_code, null);
    assert.equal(err.trace_id, null);
    assert.deepEqual(err.body, [{ id: 1 }, { id: 2 }], "full body preserved on the property");
    assert.equal(err.docs, "https://run402.com/errors/#R402_DB_ERROR");
  });

  it("200 with `{ ok: true }` (no rows key) → throws R402_DB_SQL_RESULT_SHAPE naming keys only", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const err = (await catchThrown(() => adminDb().sql("SELECT 1"))) as InstanceType<
      typeof R402DbError
    >;
    assert.ok(err instanceof R402DbError);
    assert.equal(err.code, "R402_DB_SQL_RESULT_SHAPE");
    assert.equal(err.status, 200);
    assert.equal(
      err.message,
      "SQL result shape (200): expected envelope { rows: [...] }, got object(keys=ok)",
    );
    assert.ok(!err.message.includes("true"), "message names keys, never values");
    assert.deepEqual(err.body, { ok: true });
  });

  it("200 with `rows` that is not an array → throws R402_DB_SQL_RESULT_SHAPE", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({ status: "ok", rows: "nope", trace_id: "t-1" }), {
        status: 200,
      }),
    );
    const err = (await catchThrown(() => adminDb().sql("SELECT 1"))) as InstanceType<
      typeof R402DbError
    >;
    assert.equal(err.code, "R402_DB_SQL_RESULT_SHAPE");
    assert.equal(err.trace_id, "t-1", "trace_id lifted from the object body when present");
    assert.equal(
      err.message,
      "SQL result shape (200): expected envelope { rows: [...] }, got object(keys=status,rows,trace_id)",
    );
  });

  it("non-2xx still throws R402_DB_SQL_ERROR (shape guard never runs)", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({ code: "SQL_SYNTAX", trace_id: "t-2" }), { status: 400 }),
    );
    const err = (await catchThrown(() => adminDb().sql("SELEC 1"))) as InstanceType<
      typeof R402DbError
    >;
    assert.equal(err.code, "R402_DB_SQL_ERROR");
    assert.equal(err.status, 400);
    assert.equal(err.message, "SQL error (400): SQL_SYNTAX");
  });
});

// Non-ok DB responses throw a structured R402DbError whose MESSAGE is a
// stable, low-cardinality template (byte-compatible with the gateway's
// normalizeErrorMessage) and whose high-cardinality material (trace_id, full
// body) rides on PROPERTIES, so a fresh trace_id per event does not defeat
// grouping.
describe("R402DbError — structured DB errors (D10)", () => {
  describe("adminDb().sql() — R402_DB_SQL_ERROR", () => {
    it("envelope JSON with code + trace_id → canonical message + populated properties", async () => {
      mock.method(globalThis, "fetch", async () =>
        new Response(
          JSON.stringify({
            code: "QUOTA_EXCEEDED",
            message: "storage quota exceeded for project prj_test",
            trace_id: "trace-abc-123",
          }),
          { status: 402 },
        ),
      );
      const err = (await catchThrown(() => adminDb().sql("SELECT 1"))) as InstanceType<
        typeof R402DbError
      >;
      assert.ok(err instanceof R402DbError, "is R402DbError");
      assert.ok(err instanceof Error, "is Error");
      assert.equal(err.name, "R402DbError");
      assert.equal(err.message, "SQL error (402): QUOTA_EXCEEDED");
      assert.equal(err.code, "R402_DB_SQL_ERROR");
      assert.equal(err.status, 402);
      assert.equal(err.trace_id, "trace-abc-123");
      assert.equal(err.remote_code, "QUOTA_EXCEEDED");
      assert.deepEqual(err.body, {
        code: "QUOTA_EXCEEDED",
        message: "storage quota exceeded for project prj_test",
        trace_id: "trace-abc-123",
      });
    });

    it("envelope with only `error` field → remote_code falls back to it", async () => {
      mock.method(globalThis, "fetch", async () =>
        new Response(JSON.stringify({ error: "PGRST301", trace_id: "t-9" }), { status: 401 }),
      );
      const err = (await catchThrown(() => adminDb().sql("SELECT 1"))) as InstanceType<
        typeof R402DbError
      >;
      assert.equal(err.message, "SQL error (401): PGRST301");
      assert.equal(err.remote_code, "PGRST301");
      assert.equal(err.trace_id, "t-9");
    });

    it("JSON object without code/error → `<envelope>` literal in message", async () => {
      mock.method(globalThis, "fetch", async () =>
        new Response(JSON.stringify({ message: "something broke", detail: "x" }), { status: 500 }),
      );
      const err = (await catchThrown(() => adminDb().sql("SELECT 1"))) as InstanceType<
        typeof R402DbError
      >;
      assert.equal(err.message, "SQL error (500): <envelope>");
      assert.equal(err.remote_code, "<envelope>");
      assert.equal(err.trace_id, null, "no trace_id field → null");
      assert.deepEqual(err.body, { message: "something broke", detail: "x" });
    });

    it("non-JSON body → legacy verbatim message shape, properties still attached", async () => {
      mock.method(globalThis, "fetch", async () =>
        new Response("upstream 502 Bad Gateway", { status: 502 }),
      );
      const err = (await catchThrown(() => adminDb().sql("SELECT 1"))) as InstanceType<
        typeof R402DbError
      >;
      assert.equal(err.message, "SQL error (502): upstream 502 Bad Gateway");
      assert.equal(err.code, "R402_DB_SQL_ERROR");
      assert.equal(err.status, 502);
      assert.equal(err.remote_code, null);
      assert.equal(err.trace_id, null);
      assert.equal(err.body, "upstream 502 Bad Gateway", "raw string body preserved");
    });

    it("JSON array body (non-object) → legacy verbatim shape", async () => {
      mock.method(globalThis, "fetch", async () =>
        new Response(JSON.stringify([{ code: "X" }]), { status: 400 }),
      );
      const err = (await catchThrown(() => adminDb().sql("SELECT 1"))) as InstanceType<
        typeof R402DbError
      >;
      assert.equal(err.message, `SQL error (400): ${JSON.stringify([{ code: "X" }])}`);
      assert.equal(err.remote_code, null);
      assert.equal(err.trace_id, null);
    });
  });

  describe("QueryBuilder — R402_DB_QUERY_ERROR", () => {
    it("gateway envelope JSON with code + trace_id → canonical message + properties", async () => {
      // 403 is NOT a schema-cache-transient status, so it throws immediately.
      mock.method(globalThis, "fetch", async () =>
        new Response(
          JSON.stringify({ code: "RLS_DENIED", message: "row-level security", trace_id: "tr-77" }),
          { status: 403 },
        ),
      );
      const err = (await catchThrown(() => adminDb().from("users").select())) as InstanceType<
        typeof R402DbError
      >;
      assert.ok(err instanceof R402DbError);
      assert.equal(err.name, "R402DbError");
      assert.equal(err.message, "PostgREST error (403): RLS_DENIED");
      assert.equal(err.code, "R402_DB_QUERY_ERROR");
      assert.equal(err.status, 403);
      assert.equal(err.remote_code, "RLS_DENIED");
      assert.equal(err.trace_id, "tr-77");
    });

    it("PostgREST-native PGRST-code body (non-transient status) → remote_code + null trace_id", async () => {
      // 409 with a PGRST code is a genuine conflict, NOT a schema-cache
      // reload race (which is 404/503, or 400+PGRST204/205), so it throws.
      mock.method(globalThis, "fetch", async () =>
        new Response(
          JSON.stringify({ code: "PGRST116", message: "no rows", details: "0 rows" }),
          { status: 409 },
        ),
      );
      const err = (await catchThrown(() => adminDb().from("users").select())) as InstanceType<
        typeof R402DbError
      >;
      assert.equal(err.message, "PostgREST error (409): PGRST116");
      assert.equal(err.remote_code, "PGRST116");
      assert.equal(err.trace_id, null, "PostgREST-native errors carry no trace_id");
    });

    it("non-JSON body → legacy verbatim message shape, properties still attached", async () => {
      mock.method(globalThis, "fetch", async () =>
        new Response("nope", { status: 500 }),
      );
      const err = (await catchThrown(() => adminDb().from("users").select())) as InstanceType<
        typeof R402DbError
      >;
      assert.equal(err.message, "PostgREST error (500): nope");
      assert.equal(err.code, "R402_DB_QUERY_ERROR");
      assert.equal(err.status, 500);
      assert.equal(err.remote_code, null);
      assert.equal(err.trace_id, null);
      assert.equal(err.body, "nope");
    });

    it("schema-cache retry logic is untouched — 400+PGRST204 retries then resolves", async () => {
      // The retry gate reads the raw errBody (errBody.includes('PGRST204'))
      // BEFORE throwing; the structured-error change must not disturb it.
      let calls = 0;
      mock.method(globalThis, "fetch", async () => {
        calls++;
        if (calls === 1) {
          return new Response(JSON.stringify({ code: "PGRST204" }), { status: 400 });
        }
        return new Response(JSON.stringify([{ id: 1 }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });
      const rows = await adminDb().from("users").select();
      assert.equal(calls, 2, "retried once before succeeding");
      assert.deepEqual(rows, [{ id: 1 }]);
    });
  });
});

describe("db(req).from() — caller-context on /rest/v1", () => {
  let lastFetchUrl: string;
  let lastFetchOpts: RequestInit;

  beforeEach(() => {
    lastFetchUrl = "";
    lastFetchOpts = {};
    mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
      lastFetchUrl = url;
      lastFetchOpts = opts;
      return new Response(JSON.stringify([{ id: 1 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
  });

  it("forwards the caller's Authorization header to PostgREST", async () => {
    const req = makeRequest("Bearer alice_jwt");
    await db(req).from("workouts").select();
    assert.equal(lastFetchUrl, "https://test.run402.com/rest/v1/workouts?select=*");
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.apikey, "anon_test", "apikey is anon, NOT service_key");
    assert.equal(headers.Authorization, "Bearer alice_jwt", "Authorization is caller's, NOT service_key");
  });

  it("routes to /rest/v1 (NOT /admin/v1/rest)", async () => {
    const req = makeRequest("Bearer alice_jwt");
    await db(req).from("workouts").select();
    assert.ok(lastFetchUrl.startsWith("https://test.run402.com/rest/v1/"));
    assert.ok(!lastFetchUrl.includes("/admin/v1/rest"));
  });

  it("uses anon apikey without Authorization when caller was unauthenticated — PostgREST returns 401 for tables requiring auth", async () => {
    mock.method(globalThis, "fetch", async (_url: string, opts: RequestInit) => {
      lastFetchOpts = opts;
      return new Response("no policy", { status: 401 });
    });
    const req = makeRequest(); // no Authorization header
    await assert.rejects(
      async () => { await db(req).from("workouts").select(); },
      (err: Error) => err.message.includes("PostgREST error (401)"),
    );
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.apikey, "anon_test");
    assert.equal(headers.Authorization, undefined, "Authorization must NOT be set when caller had none");
  });

  it("handles mixed-case Authorization header name from incoming Request", async () => {
    // Node's Request normalizes header names to lowercase, but we assert
    // robustness to either spelling since user code might forward a
    // hand-built Request with capitalized header names.
    const req = new Request("https://fn.localhost/", {
      method: "POST",
      headers: { Authorization: "Bearer bob_jwt" },
    });
    await db(req).from("workouts").select();
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer bob_jwt");
  });
});

describe("legacy db.from / db.sql shim — REMOVED", () => {
  it("db.from is no longer attached to the db function (object access errors)", () => {
    // Guard against accidental reintroduction of the legacy admin shim.
    // db is a function, not an object — `db.from` and `db.sql` must NOT exist.
    const dbAny = db as unknown as Record<string, unknown>;
    assert.equal(typeof dbAny.from, "undefined", "db.from must not exist (use db(req).from or adminDb().from)");
    assert.equal(typeof dbAny.sql, "undefined", "db.sql must not exist (use adminDb().sql)");
  });
});

// Capability `astro-ssr-runtime` (v1.52). Verifies db() (no arg) reads
// the Authorization header from the active AsyncLocalStorage context.
describe("db() — ALS-context form (no explicit Request)", () => {
  let lastFetchOpts: RequestInit;

  beforeEach(() => {
    lastFetchOpts = {};
    mock.method(globalThis, "fetch", async (_url: string, opts: RequestInit) => {
      lastFetchOpts = opts;
      return new Response(JSON.stringify([{ id: 1 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
  });

  it("reads Authorization from the active ALS context when no req is passed", async () => {
    const { runWithContext } = await import("./runtime-context.js");
    await runWithContext(
      {
        requestId: "req_test",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: "en",
        defaultLocale: "en",
        host: "test.run402.com",
        request: {
          method: "GET",
          url: "/the-guys",
          headers: { authorization: "Bearer alice_jwt" },
        },
      },
      async () => {
        await db().from("pages").select();
      },
    );
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer alice_jwt", "ALS-context Authorization must flow into the PostgREST call");
  });

  it("falls back to anon apikey when no req AND no ALS context exist", async () => {
    // Outside an ALS scope, db() with no arg sends without Authorization.
    // This is the v0.x behavior for unauthenticated calls.
    await db().from("pages").select();
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.apikey, "anon_test");
    assert.equal(headers.Authorization, undefined, "no Authorization when neither req nor ALS context present");
  });

  it("explicit req argument takes precedence over ALS context", async () => {
    const { runWithContext } = await import("./runtime-context.js");
    await runWithContext(
      {
        requestId: "req_test",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: "en",
        defaultLocale: "en",
        host: "test.run402.com",
        request: {
          method: "GET",
          url: "/the-guys",
          headers: { authorization: "Bearer ALS_TOKEN" },
        },
      },
      async () => {
        // explicit req with a DIFFERENT auth header should win
        const explicit = new Request("https://fn.localhost/", {
          method: "POST",
          headers: { Authorization: "Bearer EXPLICIT_TOKEN" },
        });
        await db(explicit).from("pages").select();
      },
    );
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer EXPLICIT_TOKEN", "explicit req wins over ALS");
  });
});

describe("db() actor-context propagation (auth-aware-ssr)", () => {
  let lastFetchUrl: string;
  let lastFetchOpts: RequestInit;

  beforeEach(() => {
    lastFetchUrl = "";
    lastFetchOpts = {};
    mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
      lastFetchUrl = url;
      lastFetchOpts = opts;
      return new Response(JSON.stringify([{ id: 1 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
  });

  it("FORWARDS the gateway-minted actor token rather than signing one", async () => {
    // The runtime forwards the actor token the gateway minted; a tenant
    // Lambda holds nothing that can sign.
    const { runWithContext } = await import("./runtime-context.js");
    await runWithContext(
      {
        requestId: "req_test",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: null,
        defaultLocale: null,
        host: "test.run402.com",
        request: {
          method: "GET",
          url: "/forum",
          headers: { "x-run402-actor-token": "GATEWAY_MINTED_TOKEN" },
        },
        actor: {
          id: "user-uuid-1",
          email: "u@example.com",
          isTest: true,
          emailVerified: true,
          authTime: 1779960000,
          amr: ["passkey"],
          amrTimes: { passkey: 1779960000 },
          authzVersion: 7,
          sessionId: "sess-uuid-1",
        },
      },
      async () => {
        await db().from("topics").select();
      },
    );

    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer GATEWAY_MINTED_TOKEN");
  });

  it("reads the forwarded token from a Headers instance too", async () => {
    // The entry wrapper passes a real `Request`, so headers arrive as a
    // `Headers` instance rather than a plain object. Both shapes must work.
    const { runWithContext } = await import("./runtime-context.js");
    await runWithContext(
      {
        requestId: "req_test",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: null,
        defaultLocale: null,
        host: "test.run402.com",
        request: {
          method: "GET",
          url: "/forum",
          headers: new Headers({ "x-run402-actor-token": "FROM_HEADERS_OBJ" }),
        },
        actor: {
          id: "user-uuid-1",
          email: "u@example.com",
          emailVerified: true,
          authTime: 1779960000,
          amr: ["password"],
          amrTimes: { password: 1779960000 },
          authzVersion: 1,
          sessionId: "sess-uuid-1",
        },
      },
      async () => {
        await db().from("topics").select();
      },
    );
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer FROM_HEADERS_OBJ");
  });

  it("a verified actor with NO forwarded token goes anonymous, never to the inbound header", async () => {
    // The defense-in-depth property this replaces: the actor is VERIFIED state
    // (gateway-signed envelope, checked by this SDK). Falling through to a
    // caller-supplied Authorization would let an unverified header overwrite
    // the verified identity downstream. Near-unreachable in practice — the
    // gateway mints the token in the same block that signs the envelope — but
    // the safe answer when it happens is anonymous, not "trust the caller".
    const { runWithContext } = await import("./runtime-context.js");
    await runWithContext(
      {
        requestId: "req_test",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: null,
        defaultLocale: null,
        host: "test.run402.com",
        request: {
          method: "GET",
          url: "/forum",
          headers: { authorization: "Bearer SOMEONE_ELSE" },
        },
        actor: {
          id: "verified-user-uuid",
          email: "v@example.com",
          emailVerified: true,
          authTime: 1779960000,
          amr: ["password"],
          amrTimes: { password: 1779960000 },
          authzVersion: 1,
          sessionId: "sess-verified",
        },
      },
      async () => {
        await db().from("topics").select();
      },
    );

    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.notEqual(
      headers.Authorization,
      "Bearer SOMEONE_ELSE",
      "an unverified inbound header must never win over a verified actor",
    );
  });

  it("does NOT mint a JWT when actor is null (anonymous request)", async () => {
    const { runWithContext } = await import("./runtime-context.js");
    await runWithContext(
      {
        requestId: "req_test",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: null,
        defaultLocale: null,
        host: "test.run402.com",
        request: { method: "GET", url: "/", headers: {} },
        actor: null,
      },
      async () => {
        await db().from("public").select();
      },
    );
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, undefined, "anonymous → no Bearer");
    assert.equal(headers.apikey, "anon_test", "apikey is the anon key");
  });

  it("db(REQ) — the explicit form — also honours the forwarded token", async () => {
    // The two overloads must resolve the SAME identity. db(req) takes a
    // different auth path (extractAuth) from db() (extractAuthFromAls), and
    // only the latter originally learned about the forwarded token — so a
    // cookie-authenticated visitor ran ANONYMOUS through db(req) and as
    // themselves through db(). Same page, same user, two identities depending
    // on which overload the author used. Found by the live e2e, not by unit
    // tests: both forms were only ever exercised with an explicit Bearer.
    const { runWithContext } = await import("./runtime-context.js");
    const request = new Request("https://test.run402.com/forum", {
      headers: { "x-run402-actor-token": "GATEWAY_TOKEN" },
    });
    await runWithContext(
      {
        requestId: "req_test",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: null,
        defaultLocale: null,
        host: "test.run402.com",
        request: { method: "GET", url: "/forum", headers: request.headers },
        actor: {
          id: "user-uuid-1",
          email: "u@example.com",
          emailVerified: true,
          authTime: 1779960000,
          amr: ["password"],
          amrTimes: { password: 1779960000 },
          authzVersion: 1,
          sessionId: "sess-uuid-1",
        },
      },
      async () => {
        await db(request).from("topics").select();
      },
    );
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer GATEWAY_TOKEN");
  });

  it("an explicit inbound Authorization still WINS over the forwarded token in db(req)", async () => {
    // The fallback must not become an override: explicit Bearer flows
    // (mobile, server-to-server) pass their own credential and must keep it.
    const { runWithContext } = await import("./runtime-context.js");
    const request = new Request("https://test.run402.com/forum", {
      headers: {
        authorization: "Bearer EXPLICIT_CALLER_TOKEN",
        "x-run402-actor-token": "GATEWAY_TOKEN",
      },
    });
    await runWithContext(
      {
        requestId: "req_test",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: null,
        defaultLocale: null,
        host: "test.run402.com",
        request: { method: "GET", url: "/forum", headers: request.headers },
        actor: null,
      },
      async () => {
        await db(request).from("topics").select();
      },
    );
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer EXPLICIT_CALLER_TOKEN");
  });

  it("the forwarded actor token wins over an inbound Authorization header", async () => {
    // The direct successor to the mint-from-actor rule: an unverified inbound
    // header must never displace the identity the gateway established. It is
    // now the FORWARDED token that wins rather than a locally minted one.
    const { runWithContext } = await import("./runtime-context.js");
    await runWithContext(
      {
        requestId: "req_test",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: null,
        defaultLocale: null,
        host: "test.run402.com",
        request: {
          method: "GET",
          url: "/forum",
          headers: {
            authorization: "Bearer SOMEONE_ELSE",
            "x-run402-actor-token": "GATEWAY_TOKEN_FOR_VERIFIED_USER",
          },
        },
        actor: {
          id: "verified-user-uuid",
          email: "v@example.com",
          emailVerified: true,
          authTime: 1779960000,
          amr: ["passkey"],
          amrTimes: { passkey: 1779960000 },
          authzVersion: 0,
          sessionId: "verified-sess",
        },
      },
      async () => {
        await db().from("topics").select();
      },
    );
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer GATEWAY_TOKEN_FOR_VERIFIED_USER");
  });
});

describe("single() / maybeSingle() row modes", () => {
  function mockRows(rows: unknown[]) {
    mock.method(globalThis, "fetch", async () => {
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
  }

  it("maybeSingle resolves the row object on exactly one match", async () => {
    mockRows([{ id: 7, name: "only" }]);
    const row = await adminDb().from("users").select().eq("id", 7).maybeSingle();
    assert.deepEqual(row, { id: 7, name: "only" });
  });

  it("maybeSingle resolves null on zero rows", async () => {
    mockRows([]);
    const row = await adminDb().from("users").select().eq("id", 404).maybeSingle();
    assert.equal(row, null);
  });

  it("maybeSingle throws a 406 R402DbError on multiple rows", async () => {
    mockRows([{ id: 1 }, { id: 2 }]);
    const err = (await catchThrown(() =>
      adminDb().from("users").select().maybeSingle() as unknown as Promise<unknown>,
    )) as InstanceType<typeof R402DbError>;
    assert.equal(err.name, "R402DbError");
    assert.equal(err.status, 406);
    assert.equal(err.message, "PostgREST error (406): maybeSingle() got multiple rows");
  });

  it("single resolves the row object on exactly one match", async () => {
    mockRows([{ id: 7 }]);
    const row = await adminDb().from("users").select().eq("id", 7).single();
    assert.deepEqual(row, { id: 7 });
  });

  it("single throws a 406 R402DbError on zero rows", async () => {
    mockRows([]);
    const err = (await catchThrown(() =>
      adminDb().from("users").select().eq("id", 404).single() as unknown as Promise<unknown>,
    )) as InstanceType<typeof R402DbError>;
    assert.equal(err.status, 406);
    assert.equal(err.message, "PostgREST error (406): single() got 0 rows");
  });

  it("single throws a 406 R402DbError on multiple rows", async () => {
    mockRows([{ id: 1 }, { id: 2 }]);
    const err = (await catchThrown(() =>
      adminDb().from("users").select().single() as unknown as Promise<unknown>,
    )) as InstanceType<typeof R402DbError>;
    assert.equal(err.status, 406);
    assert.equal(err.message, "PostgREST error (406): single() got multiple rows");
  });

  it("default many mode still resolves the raw array", async () => {
    mockRows([{ id: 1 }, { id: 2 }]);
    const rows = await adminDb().from("users").select();
    assert.deepEqual(rows, [{ id: 1 }, { id: 2 }]);
  });
});

describe("db().sql() — SQL as the request's end user (D-project-sql-endpoint-11)", () => {
  const envelope = {
    status: "ok",
    schema: "p0001",
    rows: [{ id: 1 }],
    row_count: 1,
    fields: [{ name: "id", type: "int4" }],
    statements: [{ command: "SELECT", row_count: 1 }],
    warnings: [],
    actor: { user_id: "user-uuid-1" },
    role: "authenticated",
  };
  let fetchCalls: { url: string; opts: RequestInit }[];

  beforeEach(() => {
    fetchCalls = [];
    mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
      fetchCalls.push({ url, opts });
      return new Response(JSON.stringify(envelope), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
  });

  const lastHeaders = () => fetchCalls[fetchCalls.length - 1]!.opts.headers as Record<string, string>;
  const lastBody = () => JSON.parse(fetchCalls[fetchCalls.length - 1]!.opts.body as string) as Record<string, unknown>;

  it("posts the service key with as_actor: true to /projects/v1/:project_id/sql", async () => {
    const result = await db().sql("SELECT * FROM threads");
    assert.equal(fetchCalls[0]!.url, "https://test.run402.com/projects/v1/prj_test/sql");
    assert.equal(fetchCalls[0]!.opts.method, "POST");
    const headers = lastHeaders();
    assert.equal(headers.Authorization, "Bearer sk_test");
    assert.equal(headers["Content-Type"], "application/json");
    assert.match(headers["Run402-Client"]!, /^surface="function"/);
    assert.equal("x-run402-actor-token" in headers, false, "no actor token outside a request context");
    assert.deepEqual(lastBody(), { sql: "SELECT * FROM threads", params: [], as_actor: true });
    assert.deepEqual(result, envelope);
  });

  it("sends params, and group as the body's group", async () => {
    await db({ group: "2" }).sql("SELECT * FROM threads WHERE title = $1", ["hi"]);
    assert.deepEqual(lastBody(), {
      sql: "SELECT * FROM threads WHERE title = $1",
      params: ["hi"],
      as_actor: true,
      group: "2",
    });
  });

  it("forwards the gateway-minted actor token, bare, under x-run402-actor-token (ALS form)", async () => {
    const { runWithContext } = await import("./runtime-context.js");
    await runWithContext(
      {
        requestId: "req_test",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: null,
        defaultLocale: null,
        host: "test.run402.com",
        request: {
          method: "GET",
          url: "/threads",
          headers: { "x-run402-actor-token": "GATEWAY_MINTED_TOKEN" },
        },
        actor: {
          id: "user-uuid-1",
          email: "u@example.com",
          emailVerified: true,
          authTime: 1779960000,
          amr: ["passkey"],
          amrTimes: { passkey: 1779960000 },
          authzVersion: 7,
          sessionId: "sess-uuid-1",
        },
      },
      async () => {
        await db().sql("SELECT 1");
      },
    );
    const headers = lastHeaders();
    assert.equal(headers["x-run402-actor-token"], "GATEWAY_MINTED_TOKEN");
    assert.equal(headers.Authorization, "Bearer sk_test", "the service key stays the credential; the token names the actor");
  });

  it("a verified actor with NO forwarded token sends no actor token (never the inbound header)", async () => {
    const { runWithContext } = await import("./runtime-context.js");
    await runWithContext(
      {
        requestId: "req_test",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: null,
        defaultLocale: null,
        host: "test.run402.com",
        request: {
          method: "GET",
          url: "/threads",
          headers: { authorization: "Bearer CALLER_SUPPLIED" },
        },
        actor: {
          id: "user-uuid-1",
          email: "u@example.com",
          emailVerified: true,
          authTime: 1779960000,
          amr: ["passkey"],
          amrTimes: { passkey: 1779960000 },
          authzVersion: 7,
          sessionId: "sess-uuid-1",
        },
      },
      async () => {
        await db().sql("SELECT 1");
      },
    );
    assert.equal("x-run402-actor-token" in lastHeaders(), false);
  });

  it("db(req) and db({ request }) forward the request's actor token the same way", async () => {
    const req = new Request("https://fn.localhost/", {
      method: "POST",
      headers: { "x-run402-actor-token": "FROM_REQUEST" },
    });
    await db(req).sql("SELECT 1");
    assert.equal(lastHeaders()["x-run402-actor-token"], "FROM_REQUEST");
    await db({ request: req, group: "7" }).sql("SELECT 1");
    assert.equal(lastHeaders()["x-run402-actor-token"], "FROM_REQUEST");
    assert.equal(lastBody().group, "7");
  });

  it("an explicit Bearer on the request is forwarded bare, as db(req).from() forwards it", async () => {
    await db(makeRequest("Bearer USER_JWT")).sql("SELECT 1");
    assert.equal(lastHeaders()["x-run402-actor-token"], "USER_JWT");
  });

  it("a non-2xx throws R402_DB_SQL_ERROR with the gateway code, as adminDb().sql() does", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({ code: "REST_PERMISSION_DENIED", message: "denied", trace_id: "tr_1" }), { status: 403 }),
    );
    const err = (await catchThrown(() => db().sql("INSERT INTO threads (circle_id) VALUES (3)"))) as InstanceType<typeof R402DbError>;
    assert.ok(err instanceof R402DbError);
    assert.equal(err.code, "R402_DB_SQL_ERROR");
    assert.equal(err.status, 403);
    assert.equal(err.remote_code, "REST_PERMISSION_DENIED");
    assert.equal(err.trace_id, "tr_1");
    assert.equal(err.message, "SQL error (403): REST_PERMISSION_DENIED");
  });

  it("a 2xx that is not the envelope throws R402_DB_SQL_RESULT_SHAPE", async () => {
    mock.method(globalThis, "fetch", async () => new Response(JSON.stringify([{ id: 1 }]), { status: 200 }));
    const err = (await catchThrown(() => db().sql("SELECT 1"))) as InstanceType<typeof R402DbError>;
    assert.equal(err.code, "R402_DB_SQL_RESULT_SHAPE");
  });

  it("without RUN402_SERVICE_KEY it throws before any request, naming the variable", async () => {
    const { config } = await import("./config.js");
    const saved = config.SERVICE_KEY;
    (config as { SERVICE_KEY: string | undefined }).SERVICE_KEY = undefined;
    try {
      const err = (await catchThrown(() => db().sql("SELECT 1"))) as Error;
      assert.match(err.message, /RUN402_SERVICE_KEY/);
      assert.equal(fetchCalls.length, 0);
      // from() needs only the anon key and keeps working.
      await db().from("threads").select();
      assert.equal(fetchCalls.length, 1);
    } finally {
      (config as { SERVICE_KEY: string | undefined }).SERVICE_KEY = saved;
    }
  });
});

describe("db({ group }) — the current group on from() (Run402-Group)", () => {
  let lastFetchOpts: RequestInit;

  beforeEach(() => {
    lastFetchOpts = {};
    mock.method(globalThis, "fetch", async (_url: string, opts: RequestInit) => {
      lastFetchOpts = opts;
      return new Response(JSON.stringify([{ id: 1 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
  });

  it("sends Run402-Group on every from() request", async () => {
    await db({ group: "2" }).from("threads").select();
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers["Run402-Group"], "2");
    assert.equal(headers.apikey, "anon_test");
    assert.equal("Authorization" in headers, false);
  });

  it("db({ request, group }) keeps the request's authorization beside the group", async () => {
    await db({ request: makeRequest("Bearer USER_JWT"), group: "2" }).from("threads").insert({ text: "hi" });
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers["Run402-Group"], "2");
    assert.equal(headers.Authorization, "Bearer USER_JWT");
    assert.equal(lastFetchOpts.method, "POST");
  });

  it("no group means no header, on db(), db(req) and db({})", async () => {
    for (const client of [db(), db(makeRequest()), db({})]) {
      await client.from("threads").select();
      assert.equal("Run402-Group" in (lastFetchOpts.headers as Record<string, string>), false);
    }
  });

  it("refuses an empty group before any request", () => {
    assert.throws(() => db({ group: "" }), /group/);
  });
});

// project-sql-endpoint "First-party SQL clients wait out a retryable refusal".
describe("adminDb().sql() — waits out a retryable refusal", () => {
  const ok = () => new Response(JSON.stringify({ status: "ok", rows: [{ id: 1 }], row_count: 1 }), { status: 200 });
  const busy = (retryAfter = "1") =>
    new Response(
      JSON.stringify({ code: "PROJECT_DATABASE_BUSY", retryable: true, safe_to_retry: true, mutation_state: "none", details: { retry_after_seconds: 1 } }),
      { status: 503, headers: { "Retry-After": retryAfter, "Content-Type": "application/json" } },
    );
  // The gateway's side of Run402-Connection-Wait-Ms: it waits for a connection
  // at most what the header says (and never past its 5-second ceiling).
  const connectionWait = (init: RequestInit | undefined): number => {
    const value = (init?.headers as Record<string, string> | undefined)?.["Run402-Connection-Wait-Ms"];
    assert.ok(value !== undefined, "every attempt says how long the gateway may wait for a connection");
    return Math.min(Number(value), 5_000);
  };

  // Advance the mocked clock until the call settles, letting each fetch resolve between ticks.
  async function drive<T>(p: Promise<T>, stepMs = 250, maxSteps = 200): Promise<T> {
    let settled = false;
    p.then(() => { settled = true; }, () => { settled = true; });
    for (let i = 0; i < maxSteps && !settled; i++) {
      await new Promise((r) => setImmediate(r));
      mock.timers.tick(stepMs);
    }
    return p;
  }

  beforeEach(() => {
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
  });

  it("repeats after Retry-After and returns the answer once the pause lifts", async () => {
    const answers = [busy(), busy(), ok()];
    let calls = 0;
    mock.method(globalThis, "fetch", async () => answers[calls++]!);
    const result = await drive(adminDb().sql("INSERT INTO pages (slug) VALUES ('x') RETURNING id"));
    mock.timers.reset();
    assert.deepEqual(result.rows, [{ id: 1 }]);
    assert.equal(calls, 3);
  });

  it("throws on the first attempt for an error that is not safe to retry", async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      calls++;
      return new Response(JSON.stringify({ code: "VALIDATION_FAILED", retryable: false, safe_to_retry: true }), { status: 400 });
    });
    const err = (await catchThrown(() => drive(adminDb().sql("SELEC 1")))) as InstanceType<typeof R402DbError>;
    mock.timers.reset();
    assert.equal(calls, 1);
    assert.equal(err.status, 400);
    assert.equal(err.attempts, undefined);
  });

  it("a refusal that lasts past the 8-second budget is thrown with attempts and waited_ms", async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      calls++;
      return busy();
    });
    const startedAt = Date.now();
    const err = (await catchThrown(() => drive(adminDb().sql("INSERT INTO t VALUES (1)")))) as InstanceType<typeof R402DbError>;
    const elapsed = Date.now() - startedAt;
    mock.timers.reset();
    assert.ok(err instanceof R402DbError);
    assert.equal(err.status, 503);
    assert.equal(err.remote_code, "PROJECT_DATABASE_BUSY");
    assert.ok(calls > 1);
    assert.equal(err.attempts, calls);
    assert.ok(typeof err.waited_ms === "number" && err.waited_ms > 0);
    assert.ok(elapsed <= 8_000, `stayed within the budget (${elapsed} ms)`);
  });

  it("slow attempts count against the budget: the whole call ends within 8 seconds", async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 3_000));
      return busy();
    });
    const startedAt = Date.now();
    const err = (await catchThrown(() => drive(adminDb().sql("INSERT INTO t VALUES (1)")))) as InstanceType<typeof R402DbError>;
    const elapsed = Date.now() - startedAt;
    mock.timers.reset();
    assert.equal(err.remote_code, "PROJECT_DATABASE_BUSY");
    assert.equal(calls, 2, "a third 3-second attempt would end past the budget");
    assert.equal(err.attempts, 2);
    assert.ok(elapsed <= 8_000, `the call ended within the budget (${elapsed} ms)`);
  });

  it("a Retry-After the remaining budget cannot cover throws at once", async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async () => {
      calls++;
      return busy("30");
    });
    const err = (await catchThrown(() => drive(adminDb().sql("INSERT INTO t VALUES (1)")))) as InstanceType<typeof R402DbError>;
    mock.timers.reset();
    assert.equal(calls, 1);
    assert.equal(err.remote_code, "PROJECT_DATABASE_BUSY");
    assert.equal(err.attempts, 1, "the refusal the budget ended says so, even on the first attempt");
    assert.equal(err.waited_ms, 0);
  });

  it("every attempt bounds the gateway's connection wait to the budget left, so busy answers end the call by 8 seconds", async () => {
    const sent: number[] = [];
    const prefer: Array<string | undefined> = [];
    mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
      const wait = connectionWait(init);
      sent.push(Number((init!.headers as Record<string, string>)["Run402-Connection-Wait-Ms"]));
      prefer.push((init!.headers as Record<string, string>)["Prefer"]);
      await new Promise((r) => setTimeout(r, wait));
      return busy();
    });
    const startedAt = Date.now();
    const err = (await catchThrown(() => drive(adminDb().sql("INSERT INTO t VALUES (1)")))) as InstanceType<typeof R402DbError>;
    const elapsed = Date.now() - startedAt;
    mock.timers.reset();
    assert.equal(err.remote_code, "PROJECT_DATABASE_BUSY");
    assert.ok(elapsed <= 8_000, `the call ended within the budget (${elapsed} ms)`);
    assert.equal(sent[0], 7_000, "the first attempt offers the budget less the statement allowance");
    assert.ok(prefer.every((v) => v === undefined), "no Prefer: wait; a capture pauses no SQL call");
    assert.ok(sent.length >= 2 && sent.every((v, i) => i === 0 || v < sent[i - 1]!), `each attempt offers less: ${sent.join(", ")}`);
    assert.equal(err.attempts, sent.length);
  });

  it("a read that finds every connection busy for 5 seconds is repeated and answers", async () => {
    let calls = 0;
    mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
      calls++;
      if (calls === 1) {
        await new Promise((r) => setTimeout(r, connectionWait(init)));
        return busy();
      }
      return ok();
    });
    const result = await drive(adminDb().sql("SELECT id FROM members WHERE user_id = $1", ["u1"]));
    mock.timers.reset();
    assert.deepEqual(result.rows, [{ id: 1 }]);
    assert.equal(calls, 2);
  });
});

describe("sqlBatch() — several statements in one request", () => {
  const envelope = {
    status: "ok",
    schema: "p0001",
    transaction: "all",
    results: [
      { index: 0, status: "ok", command: "SELECT", rows: [{ id: 1 }], row_count: 1, fields: [{ name: "id", type: "int4" }] },
      { index: 1, status: "ok", command: "SELECT", rows: [], row_count: 0, fields: [] },
    ],
    warnings: [],
  };
  let fetchCalls: { url: string; opts: RequestInit }[];
  let answer: () => Response;

  beforeEach(() => {
    fetchCalls = [];
    answer = () => new Response(JSON.stringify(envelope), { status: 200, headers: { "Content-Type": "application/json" } });
    mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
      fetchCalls.push({ url, opts });
      return answer();
    });
  });

  const headers = () => fetchCalls[0]!.opts.headers as Record<string, string>;
  const body = () => JSON.parse(fetchCalls[0]!.opts.body as string) as Record<string, unknown>;
  const two = [{ sql: "SELECT * FROM threads WHERE family = $1", params: [7] }, { sql: "SELECT count(*) FROM marks" }];

  it("adminDb().sqlBatch() posts one request to /sql/batch with the service key and returns the envelope", async () => {
    const result = await adminDb().sqlBatch(two);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0]!.url, "https://test.run402.com/projects/v1/prj_test/sql/batch");
    assert.equal(fetchCalls[0]!.opts.method, "POST");
    assert.equal(headers().Authorization, "Bearer sk_test");
    assert.equal(headers()["Content-Type"], "application/json");
    assert.match(headers()["Run402-Client"]!, /^surface="function"/);
    assert.ok(headers()["Run402-Connection-Wait-Ms"] !== undefined, "the same connection wait as sql()");
    assert.equal(headers().Prefer, undefined);
    assert.deepEqual(body(), { statements: two, transaction: "all" });
    assert.deepEqual(result, envelope);
  });

  it("db().sqlBatch() adds as_actor and the group, as db().sql() does", async () => {
    await db({ group: "2" }).sqlBatch(two, { transaction: "each" });
    assert.deepEqual(body(), { statements: two, transaction: "each", as_actor: true, group: "2" });
    assert.equal("x-run402-actor-token" in headers(), false, "no actor token outside a request context");
  });

  it("db().sqlBatch() forwards the request's actor token", async () => {
    const { runWithContext } = await import("./runtime-context.js");
    await runWithContext(
      { request: { headers: { "x-run402-actor-token": "tok_actor" } } } as never,
      async () => { await db().sqlBatch(two); },
    );
    assert.equal(headers()["x-run402-actor-token"], "tok_actor");
  });

  it("refuses statements that are not an array before any request", async () => {
    const err = (await catchThrown(async () => adminDb().sqlBatch("SELECT 1" as never))) as Error;
    assert.match(err.message, /array of \{ sql, params\? \} statements/);
    assert.equal(fetchCalls.length, 0);
  });

  it("sends a batch of 101 statements on, and throws the gateway's refusal naming statements", async () => {
    answer = () => new Response(
      JSON.stringify({ code: "VALIDATION_FAILED", message: "statements must be an array of 1 to 100 { sql, params? } objects.", details: { field: "statements", min: 1, max: 100 }, next_actions: [{ action: "split_batch" }] }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
    const many = Array.from({ length: 101 }, () => ({ sql: "SELECT 1" }));
    const err = (await catchThrown(() => adminDb().sqlBatch(many))) as InstanceType<typeof R402DbError>;
    assert.ok(err instanceof R402DbError);
    assert.equal(err.status, 400);
    assert.equal(err.remote_code, "VALIDATION_FAILED");
    assert.equal(err.details.field, "statements");
    assert.equal(err.details.max, 100);
    assert.deepEqual(err.next_actions, [{ action: "split_batch" }]);
    assert.equal(fetchCalls.length, 1);
    assert.equal((body().statements as unknown[]).length, 101);
  });

  it("sends an unknown transaction on, and throws the gateway's refusal naming transaction", async () => {
    answer = () => new Response(
      JSON.stringify({ code: "VALIDATION_FAILED", message: "transaction must be \"all\" or \"each\".", details: { field: "transaction", allowed: ["all", "each"] } }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
    const err = (await catchThrown(() => db().sqlBatch(two, { transaction: "some" as never }))) as InstanceType<typeof R402DbError>;
    assert.equal(body().transaction, "some");
    assert.equal(err.status, 400);
    assert.equal(err.details.field, "transaction");
    assert.deepEqual(err.next_actions, []);
  });

  it("all: a failing statement throws the gateway's code and its index", async () => {
    answer = () => new Response(
      JSON.stringify({ code: "SQL_BATCH_STATEMENT_FAILED", message: "Statement 1 failed", retryable: false, safe_to_retry: true, details: { index: 1, transaction: "all" } }),
      { status: 400, headers: { "Content-Type": "application/json" } },
    );
    const err = (await catchThrown(() => adminDb().sqlBatch(two))) as InstanceType<typeof R402DbError>;
    assert.equal(err.code, "R402_DB_SQL_ERROR");
    assert.equal(err.status, 400);
    assert.equal(err.remote_code, "SQL_BATCH_STATEMENT_FAILED");
    assert.equal((err.body as { details: { index: number } }).details.index, 1);
    assert.equal(fetchCalls.length, 1, "not retried");
  });

  it("each: a partial batch returns, and its entries say how each statement went", async () => {
    const partial = { ...envelope, status: "partial", transaction: "each", results: [envelope.results[0], { index: 1, status: "error", code: "SQL_BATCH_TIME_LIMIT", message: "Not run" }] };
    answer = () => new Response(JSON.stringify(partial), { status: 200 });
    const result = await db().sqlBatch(two, { transaction: "each" });
    assert.equal(result.status, "partial");
    const failed = result.results[1]!;
    assert.ok(failed.status === "error" && failed.code === "SQL_BATCH_TIME_LIMIT");
  });

  it("a 2xx that is not the batch envelope throws R402_DB_SQL_RESULT_SHAPE naming results", async () => {
    answer = () => new Response(JSON.stringify({ status: "ok", rows: [] }), { status: 200 });
    const err = (await catchThrown(() => adminDb().sqlBatch(two))) as InstanceType<typeof R402DbError>;
    assert.equal(err.code, "R402_DB_SQL_RESULT_SHAPE");
    assert.match(err.message, /expected envelope \{ results: \[\.\.\.\] \}/);
  });

  it("waits out a busy database inside the function budget", async () => {
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let calls = 0;
    answer = () => (++calls === 1
      ? new Response(
          JSON.stringify({ code: "PROJECT_DATABASE_BUSY", retryable: true, safe_to_retry: true, mutation_state: "none", details: { retry_after_seconds: 1 } }),
          { status: 503, headers: { "Retry-After": "1", "Content-Type": "application/json" } },
        )
      : new Response(JSON.stringify(envelope), { status: 200 }));
    const pending = db().sqlBatch(two);
    let settled = false;
    pending.then(() => { settled = true; }, () => { settled = true; });
    for (let i = 0; i < 200 && !settled; i++) {
      await new Promise((r) => setImmediate(r));
      mock.timers.tick(250);
    }
    const result = await pending;
    mock.timers.reset();
    assert.equal(result.results.length, 2);
    assert.equal(calls, 2);
  });
});

describe("sql({ readOnly: true }) — functions-call-deadline", () => {
  it("adminDb().sql sends read_only: true and its params as JSON", async () => {
    let sent: { body?: string; headers?: Record<string, string> } = {};
    mock.method(globalThis, "fetch", async (_url: string, opts: RequestInit) => {
      sent = { body: opts.body as string, headers: opts.headers as Record<string, string> };
      return new Response(JSON.stringify({ rows: [{ n: 1 }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const out = await adminDb().sql("SELECT 1 AS n", [], { readOnly: true });
    assert.deepEqual(out.rows, [{ n: 1 }]);
    assert.equal(sent.headers?.["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(sent.body!), { sql: "SELECT 1 AS n", read_only: true });
    mock.restoreAll();
  });

  it("db().sql sends read_only: true beside as_actor", async () => {
    let body = "";
    mock.method(globalThis, "fetch", async (_url: string, opts: RequestInit) => {
      body = opts.body as string;
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    await db().sql("SELECT * FROM pages WHERE id = $1", [7], { readOnly: true });
    assert.deepEqual(JSON.parse(body), { sql: "SELECT * FROM pages WHERE id = $1", params: [7], as_actor: true, read_only: true });
    mock.restoreAll();
  });

  it("sends a stalled read-only statement once more and returns the second answer", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let count = 0;
    mock.method(globalThis, "fetch", (_url: string, opts: RequestInit) => {
      count++;
      if (count === 1) {
        return new Promise<Response>((_res, rej) => opts.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
      }
      return Promise.resolve(new Response(JSON.stringify({ rows: [{ ok: true }] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    });
    const pending = adminDb().sql("SELECT true AS ok", [], { readOnly: true });
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(17_000);
    const out = await pending;
    assert.deepEqual(out.rows, [{ ok: true }]);
    assert.equal(count, 2);
    mock.restoreAll();
  });

  it("never sends an ordinary statement twice", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let count = 0;
    mock.method(globalThis, "fetch", () => {
      count++;
      return Promise.resolve(new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { "Content-Type": "application/json" } }));
    });
    await adminDb().sql("UPDATE pages SET n = n + 1");
    assert.equal(count, 1);
    mock.restoreAll();
  });
});

describe("sqlBatch({ readOnly: true }) — functions-call-deadline", () => {
  const batchAnswer = () => new Response(JSON.stringify({ status: "ok", schema: "p0001", transaction: "each", results: [{ index: 0, status: "ok", command: "SELECT", rows: [{ n: 1 }], row_count: 1, fields: [] }], warnings: [] }), { status: 200, headers: { "Content-Type": "application/json" } });

  it("adminDb().sqlBatch and db().sqlBatch send read_only: true", async () => {
    const bodies: unknown[] = [];
    mock.method(globalThis, "fetch", async (_url: string, opts: RequestInit) => {
      bodies.push(JSON.parse(opts.body as string));
      return batchAnswer();
    });
    await adminDb().sqlBatch([{ sql: "SELECT 1 AS n" }], { transaction: "each", readOnly: true });
    await db().sqlBatch([{ sql: "SELECT 1 AS n" }], { readOnly: true });
    await adminDb().sqlBatch([{ sql: "SELECT 1 AS n" }]);
    assert.deepEqual(bodies[0], { statements: [{ sql: "SELECT 1 AS n" }], transaction: "each", read_only: true });
    assert.deepEqual(bodies[1], { statements: [{ sql: "SELECT 1 AS n" }], transaction: "all", as_actor: true, read_only: true });
    assert.equal("read_only" in (bodies[2] as object), false, "no flag unless asked");
    mock.restoreAll();
  });

  it("sends a stalled read-only batch once more; an ordinary batch is never sent twice", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    let count = 0;
    mock.method(globalThis, "fetch", (_url: string, opts: RequestInit) => {
      count++;
      if (count === 1) {
        return new Promise<Response>((_res, rej) => opts.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
      }
      return Promise.resolve(batchAnswer());
    });
    const pending = adminDb().sqlBatch([{ sql: "SELECT 1 AS n" }], { readOnly: true });
    await new Promise((r) => setImmediate(r));
    t.mock.timers.tick(17_000);
    const out = await pending;
    assert.equal(out.results.length, 1);
    assert.equal(count, 2);

    count = 10;
    await adminDb().sqlBatch([{ sql: "UPDATE pages SET n = 1" }]);
    assert.equal(count, 11);
    mock.restoreAll();
  });
});
