import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";

import { errors } from "./errors.js";
import { runWithContext, type RunRequestContext } from "./runtime-context.js";

// The slots the bundled entry wrapper creates on every invocation
// (specs/run402/function-diagnostics.md "A caught error the runtime noted
// travels the same side-channel"); errors.* writes into them.
function withSlots<T>(fn: (ctx: { caughtError: { value: unknown }; testTraffic: { value: boolean } }) => T): T {
  const slots = { caughtError: { value: null as unknown }, testTraffic: { value: false } };
  return runWithContext(
    {
      requestId: "req_test",
      projectId: "prj_test",
      releaseId: "rel_test",
      locale: null,
      defaultLocale: null,
      host: "app.run402.app",
      request: { method: "POST", url: "https://app.run402.app/api/pay", headers: {} },
      actor: null,
      ...slots,
    } as Parameters<typeof runWithContext>[0] & Partial<RunRequestContext>,
    () => fn(slots),
  ) as T;
}

const SYMBOL = Symbol.for("run402.getCurrentContext");

describe("errors.report", () => {
  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[SYMBOL];
  });

  it("notes the error in the request's caughtError slot", () => {
    withSlots((slots) => {
      const err = new Error("the product tax code is missing");
      assert.deepEqual(errors.report(err), { noted: true });
      assert.equal(slots.caughtError.value, err);
    });
  });

  it("keeps the first report: a later one leaves the slot as it was", () => {
    withSlots((slots) => {
      const first = new TypeError("first");
      assert.deepEqual(errors.report(first), { noted: true });
      assert.deepEqual(errors.report(new Error("second")), { noted: false });
      assert.equal(slots.caughtError.value, first);
    });
  });

  it("notes a value that is not an Error as an Error of its string form", () => {
    withSlots((slots) => {
      assert.deepEqual(errors.report("Stripe answered 502"), { noted: true });
      const noted = slots.caughtError.value;
      assert.ok(noted instanceof Error);
      assert.equal((noted as Error).message, "Stripe answered 502");
    });
  });

  it("returns { noted: false } and throws nothing outside a request", () => {
    assert.deepEqual(errors.report(new Error("at load")), { noted: false });
  });

  it("returns { noted: false } inside a context without the wrapper's slot", () => {
    runWithContext(
      {
        requestId: "req_plain",
        projectId: "prj_test",
        releaseId: "rel_test",
        locale: null,
        defaultLocale: null,
        host: "app.run402.app",
        request: { method: "GET", url: "https://app.run402.app/", headers: {} },
        actor: null,
      },
      () => assert.deepEqual(errors.report(new Error("no slot")), { noted: false }),
    );
  });

  it("reaches the wrapper's context through Symbol.for when this copy holds no store", () => {
    const slots = { caughtError: { value: null as unknown }, testTraffic: { value: false } };
    (globalThis as Record<symbol, unknown>)[SYMBOL] = () => slots;
    const err = new Error("from another copy");
    assert.deepEqual(errors.report(err), { noted: true });
    assert.equal(slots.caughtError.value, err);
  });

  it("never throws, even when the published context reader throws", () => {
    (globalThis as Record<symbol, unknown>)[SYMBOL] = () => {
      throw new Error("broken host");
    };
    assert.deepEqual(errors.report(new Error("x")), { noted: false });
  });
});

describe("errors.markTest", () => {
  afterEach(() => {
    delete (globalThis as Record<symbol, unknown>)[SYMBOL];
  });

  it("marks the request as test traffic", () => {
    withSlots((slots) => {
      assert.deepEqual(errors.markTest(), { marked: true });
      assert.equal(slots.testTraffic.value, true);
      assert.deepEqual(errors.markTest(), { marked: true }, "marking twice is still marked");
    });
  });

  it("returns { marked: false } and throws nothing outside a request", () => {
    assert.deepEqual(errors.markTest(), { marked: false });
  });
});
