import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

mock.module("./config.js", {
  namedExports: {
    config: {
      API_BASE: "https://test.run402.com",
      PROJECT_ID: "prj_test",
      SERVICE_KEY: "sk_test",
    },
  },
});

const { ai } = await import("./ai.js");
const { Run402ApiError } = await import("./api-error.js");

describe("ai.translate", () => {
  let lastFetchUrl = "";
  let lastFetchOpts: RequestInit = {};

  beforeEach(() => {
    lastFetchUrl = "";
    lastFetchOpts = {};
    mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
      lastFetchUrl = url;
      lastFetchOpts = opts;
      return new Response(JSON.stringify({ text: "Hola mundo", from: "en", to: "es" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
  });

  it("is called in the README as it is defined: the text, the language, then the options", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const calls = [...readme.matchAll(/ai\.translate\(\s*"[^"]*",\s*(\S)/g)].map((m) => m[1]);
    assert.ok(calls.length > 0, "the README shows a call");
    assert.deepEqual(calls.filter((c) => c !== '"'), [], "the second argument is the language, never an object");
  });

  it("posts to /ai/v1/translate with service credentials", async () => {
    const result = await ai.translate("Hello world", "es", { from: "en", context: "greeting" });

    assert.equal(lastFetchUrl, "https://test.run402.com/ai/v1/translate");
    assert.equal(lastFetchOpts.method, "POST");
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer sk_test");
    assert.equal(headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(lastFetchOpts.body as string), {
      text: "Hello world",
      to: "es",
      from: "en",
      context: "greeting",
    });
    assert.deepEqual(result, { text: "Hola mundo", from: "en", to: "es" });
  });

  it("omits optional from/context when not provided", async () => {
    await ai.translate("Hello", "fr");
    assert.deepEqual(JSON.parse(lastFetchOpts.body as string), { text: "Hello", to: "fr" });
  });

  it("throws on non-ok response", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({ error: "quota exceeded" }), { status: 429 }),
    );
    await assert.rejects(
      async () => { await ai.translate("x", "es"); },
      (err: unknown) =>
        err instanceof Run402ApiError && err.status === 429 && /Translation failed \(429\)/.test(err.message),
    );
  });
});

describe("ai.moderate", () => {
  it("posts to /ai/v1/moderate with service credentials", async () => {
    let lastFetchUrl = "";
    let lastFetchOpts: RequestInit = {};
    mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
      lastFetchUrl = url;
      lastFetchOpts = opts;
      return new Response(JSON.stringify({ flagged: false, categories: {} }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const result = await ai.moderate("some text to check");

    assert.equal(lastFetchUrl, "https://test.run402.com/ai/v1/moderate");
    assert.equal(lastFetchOpts.method, "POST");
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer sk_test");
    assert.equal(headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(lastFetchOpts.body as string), { text: "some text to check" });
    assert.deepEqual(result, { flagged: false, categories: {} });
  });

  it("throws on non-ok response", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({ error: "rate limited" }), { status: 429 }),
    );
    await assert.rejects(
      async () => { await ai.moderate("x"); },
      /Moderation failed \(429\)/,
    );
  });
});

describe("ai.generateImage", () => {
  let lastFetchUrl = "";
  let lastFetchOpts: RequestInit = {};

  beforeEach(() => {
    lastFetchUrl = "";
    lastFetchOpts = {};
    mock.method(globalThis, "fetch", async (url: string, opts: RequestInit) => {
      lastFetchUrl = url;
      lastFetchOpts = opts;
      return new Response(JSON.stringify({
        image: "base64-png",
        content_type: "image/png",
        aspect: "landscape",
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
  });

  it("calls the project runtime image endpoint with service credentials", async () => {
    const result = await ai.generateImage({
      prompt: "  a moonlit dream  ",
      aspect: "landscape",
    });

    assert.equal(lastFetchUrl, "https://test.run402.com/generate-image/v1");
    assert.equal(lastFetchOpts.method, "POST");
    const headers = lastFetchOpts.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer sk_test");
    assert.equal(headers["Content-Type"], "application/json");
    assert.equal(lastFetchOpts.body, JSON.stringify({
      prompt: "a moonlit dream",
      aspect: "landscape",
    }));
    assert.deepEqual(result, {
      image: "base64-png",
      content_type: "image/png",
      aspect: "landscape",
    });
  });

  it("defaults aspect to square", async () => {
    await ai.generateImage({ prompt: "avatar" });

    assert.equal(lastFetchOpts.body, JSON.stringify({
      prompt: "avatar",
      aspect: "square",
    }));
  });

  it("relays the gateway's refusal of a bad aspect as Run402ApiError", async () => {
    let sent = "";
    mock.method(globalThis, "fetch", async (_url: string, opts: RequestInit) => {
      sent = opts.body as string;
      return new Response(JSON.stringify({
        code: "VALIDATION_FAILED",
        message: "invalid aspect, must be one of: square, landscape, portrait",
        details: { field: "aspect", allowed: ["square", "landscape", "portrait"] },
        next_actions: [{ type: "edit_request" }],
      }), { status: 400, headers: { "Content-Type": "application/json" } });
    });

    await assert.rejects(
      async () => {
        await ai.generateImage({ prompt: "x", aspect: "panorama" as never });
      },
      (err: unknown) => {
        assert.ok(err instanceof Run402ApiError);
        assert.equal(err.status, 400);
        assert.equal(err.code, "VALIDATION_FAILED");
        assert.equal(err.details.field, "aspect");
        assert.deepEqual(err.next_actions, [{ type: "edit_request" }]);
        assert.match(err.message, /^Image generation failed \(400\)/);
        return true;
      },
    );
    assert.equal(JSON.parse(sent).aspect, "panorama");
  });

  it("sends a blank prompt for the gateway to judge, and refuses a missing one locally", async () => {
    let called = 0;
    mock.method(globalThis, "fetch", async () => {
      called++;
      return new Response(JSON.stringify({
        code: "VALIDATION_FAILED",
        message: "prompt is required",
        details: { field: "prompt", min: 1, max: 1000 },
      }), { status: 400 });
    });

    await assert.rejects(
      async () => {
        await ai.generateImage({ prompt: "   " });
      },
      (err: unknown) => err instanceof Run402ApiError && err.details.field === "prompt",
    );
    assert.equal(called, 1);

    await assert.rejects(
      async () => {
        await ai.generateImage({} as never);
      },
      /prompt is required/,
    );
    assert.equal(called, 1);
  });

  it("surfaces quota and spend-cap errors as ordinary runtime errors", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({
        code: "QUOTA_EXCEEDED",
        message: "Image generation runtime budget exhausted.",
      }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await assert.rejects(
      async () => {
        await ai.generateImage({ prompt: "x" });
      },
      /Image generation failed \(403\): QUOTA_EXCEEDED: Image generation runtime budget exhausted\./,
    );
  });
});

describe("ai.transcribe", () => {
  it("posts the key and languages to its project's transcribe route with service credentials", async () => {
    let url = "";
    let opts: RequestInit = {};
    const answer = { key: "voice/a.webm", sha256: "ab", text: "shalom", transcript: { schema: "run402.transcript.v1" }, reused: false, charged_usd_micros: 3000 };
    mock.method(globalThis, "fetch", async (u: string, o: RequestInit) => {
      url = u;
      opts = o;
      return new Response(JSON.stringify(answer), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const result = await ai.transcribe({ key: "voice/a.webm", languages: ["he", "en"] });
    assert.equal(url, "https://test.run402.com/projects/v1/prj_test/ai/transcribe");
    assert.equal(opts.method, "POST");
    assert.equal((opts.headers as Record<string, string>).Authorization, "Bearer sk_test");
    assert.deepEqual(JSON.parse(opts.body as string), { key: "voice/a.webm", languages: ["he", "en"] });
    assert.deepEqual(result, answer);
  });

  it("sends no languages when none are given", async () => {
    let opts: RequestInit = {};
    mock.method(globalThis, "fetch", async (_u: string, o: RequestInit) => {
      opts = o;
      return new Response("{}", { status: 200 });
    });
    await ai.transcribe({ key: "voice/a.ogg" });
    assert.deepEqual(JSON.parse(opts.body as string), { key: "voice/a.ogg" });
  });

  it("throws Run402ApiError with the gateway's code on a refusal", async () => {
    mock.method(globalThis, "fetch", async () =>
      new Response(JSON.stringify({ code: "AUDIO_TOO_LONG", message: "The recording is 840 seconds long", details: { field: "key" } }), { status: 422 }),
    );
    await assert.rejects(ai.transcribe({ key: "voice/long.ogg" }), (err: unknown) => {
      assert.ok(err instanceof Run402ApiError);
      assert.equal(err.status, 422);
      assert.equal(err.code, "AUDIO_TOO_LONG");
      assert.match(err.message, /Transcription failed \(422\)/);
      return true;
    });
  });
});
