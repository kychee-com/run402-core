// A function names the mailbox it sends from and reads its mail.
import { describe, it, mock, afterEach } from "node:test";
import assert from "node:assert/strict";

mock.module("./config.js", {
  namedExports: { config: { API_BASE: "https://test.run402.com", PROJECT_ID: "prj_test", SERVICE_KEY: "sk_test" } },
});

const { email, EmailConfigurationError } = await import("./email.js");
const { Run402ApiError } = await import("./api-error.js");

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let mailboxes: Array<Record<string, unknown>> = [];
let defaultId: string | null = "mbx_main";
let calls: Array<{ url: string; method: string; body: unknown }> = [];

function fakeGateway(reply: (url: string, method: string) => Response | undefined = () => undefined) {
  calls = [];
  mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const own = reply(url, method);
    if (own) return own;
    if (url === "https://test.run402.com/mailboxes/v1") {
      return json({ mailboxes, mailbox_settings: { default_outbound_mailbox_id: defaultId, auth_sender_mailbox_id: null } });
    }
    if (method === "POST" && url.endsWith("/messages")) {
      const id = url.split("/")[5];
      return json({ message_id: "msg_1", mailbox_id: id, from_address: (calls.at(-1)!.body as { from_address?: string }).from_address ?? "x", status: "sent" });
    }
    return json({ code: "RESOURCE_NOT_FOUND", message: "no route" }, 404);
  });
}

afterEach(() => mock.restoreAll());

const main = { mailbox_id: "mbx_main", slug: "hello", address: "hello@app.mail.run402.com", status: "active", can_send: true };
const letters = { mailbox_id: "mbx_letters", slug: "letters", address: "letters@example.com", status: "active", can_send: true };

describe("email.send names its mailbox", () => {
  it("sends from the mailbox a slug names, with from_address unchanged", async () => {
    mailboxes = [main, letters];
    fakeGateway();
    const result = await email.send({ mailbox: "letters", from_address: "ada@example.com", to: "x@y.com", subject: "S", text: "T" });
    const post = calls.find((c) => c.method === "POST")!;
    assert.equal(post.url, "https://test.run402.com/mailboxes/v1/mbx_letters/messages");
    assert.deepEqual(post.body, { to: "x@y.com", subject: "S", text: "T", from_address: "ada@example.com" });
    assert.equal(result.mailbox_id, "mbx_letters");
    assert.equal(result.from_address, "ada@example.com");
  });

  it("passes one message's footer_policy through, in raw and template mode, and none when unset", async () => {
    mailboxes = [main, letters];
    fakeGateway();
    await email.send({ mailbox: "letters", to: "x@y.com", subject: "S", text: "T", footer_policy: "none" });
    await email.send({ mailbox: "letters", to: "x@y.com", template: "notification", variables: {}, footer_policy: "run402_transparency" });
    await email.send({ mailbox: "letters", to: "x@y.com", subject: "S", text: "T" });
    assert.deepEqual(calls.filter((c) => c.method === "POST").map((c) => (c.body as { footer_policy?: string }).footer_policy), ["none", "run402_transparency", undefined]);
  });

  it("sends from the mailbox an id names, in template mode too", async () => {
    mailboxes = [main, letters];
    fakeGateway();
    await email.send({ mailbox: "mbx_letters", to: "x@y.com", template: "notification", variables: { message: "m" } });
    assert.equal(calls.find((c) => c.method === "POST")!.url, "https://test.run402.com/mailboxes/v1/mbx_letters/messages");
  });

  it("refuses a name no mailbox has with MAILBOX_NOT_FOUND, before any send", async () => {
    mailboxes = [main, letters];
    fakeGateway();
    await assert.rejects(email.send({ mailbox: "leters", to: "x@y.com", subject: "S", text: "T" }), (err: unknown) => {
      assert.ok(err instanceof EmailConfigurationError);
      assert.equal(err.code, "MAILBOX_NOT_FOUND");
      assert.deepEqual((err.details.candidates as Array<{ slug: string }>).map((c) => c.slug), ["hello", "letters"]);
      assert.equal(err.details.mailbox, "leters");
      return true;
    });
    assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  });

  it("refuses a named mailbox that cannot send with MAILBOX_NOT_SEND_READY", async () => {
    mailboxes = [main, { ...letters, mailbox_id: "mbx_frozen", slug: "frozen", status: "suspended" }];
    fakeGateway();
    await assert.rejects(email.send({ mailbox: "frozen", to: "x@y.com", subject: "S", text: "T" }), (err: unknown) => {
      assert.ok(err instanceof EmailConfigurationError);
      assert.equal(err.code, "MAILBOX_NOT_SEND_READY");
      return true;
    });
    assert.equal(calls.filter((c) => c.method === "POST").length, 0);
  });
});

describe("email reads", () => {
  it("lists the project's mailboxes as the gateway does", async () => {
    mailboxes = [main, letters];
    fakeGateway();
    const list = await email.listMailboxes();
    assert.deepEqual(list.map((m) => m.slug), ["hello", "letters"]);
  });

  it("reads one page of a named mailbox, passing the filters through", async () => {
    mailboxes = [main, letters];
    const page = { messages: [{ message_id: "m1", direction: "inbound", from_address: "a@b.com" }], has_more: true, next_cursor: "m1" };
    fakeGateway((url) => (url.includes("/mbx_letters/messages?") ? json(page) : undefined));
    const got = await email.list({ mailbox: "letters", direction: "inbound", limit: 200, after: "m0" });
    const read = calls.find((c) => c.url.includes("/messages?"))!;
    assert.equal(read.url, "https://test.run402.com/mailboxes/v1/mbx_letters/messages?limit=200&after=m0&direction=inbound");
    assert.deepEqual(got, page);
  });

  it("reads one message with its replies", async () => {
    mailboxes = [main, letters];
    const msg = { message_id: "m 1", body_text: "hi", in_reply_to_id: "m0", replies: [] };
    fakeGateway((url) => (url.endsWith("/mbx_letters/messages/m%201") ? json(msg) : undefined));
    assert.deepEqual(await email.get("m 1", { mailbox: "letters" }), msg);
  });

  it("reads a message's raw bytes as they were received, from the mailbox named", async () => {
    mailboxes = [main, letters];
    const eml = new TextEncoder().encode("From: a@example.com\r\nSubject: hi\r\n\r\nbody");
    fakeGateway((url) => (url.endsWith("/mbx_letters/messages/m%201/raw") ? new Response(eml, { headers: { "Content-Type": "message/rfc822" } }) : undefined));
    const raw = await email.getRaw("m 1", { mailbox: "letters" });
    assert.ok(raw instanceof Uint8Array);
    assert.deepEqual([...raw], [...eml]);
    fakeGateway((url) => (url.endsWith("/raw") ? json({ code: "RESOURCE_NOT_FOUND", message: "Message not found or no raw MIME available" }, 404) : undefined));
    await assert.rejects(email.getRaw("gone"), (err: unknown) => err instanceof Run402ApiError && err.status === 404);
  });

  it("reads a suspended default mailbox: a read needs no mailbox that can send", async () => {
    mailboxes = [{ ...main, status: "suspended", can_send: false }];
    fakeGateway((url) => (url.includes("/mbx_main/messages?") ? json({ messages: [], has_more: false, next_cursor: null }) : undefined));
    const got = await email.list();
    assert.equal(got.has_more, false);
  });

  it("reads the only mailbox when no default is set, and refuses to guess among several", async () => {
    defaultId = null;
    try {
      mailboxes = [letters];
      fakeGateway((url) => (url.includes("/mbx_letters/messages?") ? json({ messages: [], has_more: false, next_cursor: null }) : undefined));
      await email.list();
      mailboxes = [main, letters];
      fakeGateway();
      await assert.rejects(email.list(), (err: unknown) => err instanceof EmailConfigurationError && err.code === "AMBIGUOUS_MAILBOX");
    } finally {
      defaultId = "mbx_main";
    }
  });

  it("relays a refused read as Run402ApiError with the gateway's envelope", async () => {
    mailboxes = [main, letters];
    fakeGateway((url) => (url.includes("/messages/") ? json({ code: "RESOURCE_NOT_FOUND", message: "Message not found", next_actions: [] }, 404) : undefined));
    await assert.rejects(email.get("nope", { mailbox: "letters" }), (err: unknown) => {
      assert.ok(err instanceof Run402ApiError);
      assert.equal(err.status, 404);
      assert.equal(err.code, "RESOURCE_NOT_FOUND");
      return true;
    });
  });
});
