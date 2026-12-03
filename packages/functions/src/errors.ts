/**
 * `errors` namespace — tell the platform why a request failed, and which
 * requests are tests (capability `function-diagnostics`, the error rollup of
 * `release-error-rollup`).
 *
 * A function that throws is already filed with its error's name, message and
 * stack. A function that CATCHES an error and answers 500 or above itself
 * hands the platform nothing but the status, so its group reads "the function
 * reported no error to the gateway". `errors.report` closes that gap:
 *
 * ```ts
 * import { errors } from "@run402/functions";
 *
 * try {
 *   return json(await charge(order));
 * } catch (err) {
 *   errors.report(err);
 *   return json({ error: "payment provider unavailable" }, 502);
 * }
 * ```
 *
 * The response is unchanged: the error travels beside it to the gateway,
 * which files it under the error's own name and message and writes the
 * request's `function.error` log line. A report on a response below 500
 * files nothing. The first report of a request wins: the first error caught
 * is usually the cause of the rest.
 *
 * `errors.markTest()` says the current request is a test (one of the app's
 * own test accounts, a payment provider's test mode). A failure met only by
 * test requests is still filed and counted, but announced on the feed as
 * `error_fingerprints_observed_in_tests` rather than to the owner, until an
 * ordinary request meets it. Requests made with a run402 test session are
 * marked by the gateway already.
 *
 * Neither call ever throws (they run inside `catch` blocks, where a throw
 * would replace the real error); outside a request they do nothing and say
 * so.
 */

import { getCurrentContext } from "./runtime-context.js";

/** What `errors.report` did. `noted: false` outside a request, or when the
 *  request already holds a reported error. */
export interface ErrorReportResult {
  noted: boolean;
}

/** What `errors.markTest` did. `marked: false` outside a request. */
export interface ErrorMarkTestResult {
  marked: boolean;
}

interface Slots {
  caughtError?: { value: unknown };
  testTraffic?: { value: boolean };
}

/** The wrapper's request context: this copy's own store, else the one the
 *  entry wrapper publishes for code that resolved another copy of this
 *  package (D-function-diagnostics-9). */
function slots(): Slots | null {
  const own = getCurrentContext() as (Slots & { active?: { value: boolean } }) | undefined;
  if (own) return own.active && own.active.value === false ? null : own;
  const published = (globalThis as Record<symbol, unknown>)[Symbol.for("run402.getCurrentContext")];
  if (typeof published !== "function") return null;
  const ctx = (published as () => unknown)();
  return ctx && typeof ctx === "object" ? (ctx as Slots) : null;
}

function isRef(value: unknown): value is { value: unknown } {
  return !!value && typeof value === "object" && "value" in value;
}

function asError(value: unknown): Error {
  if (value instanceof Error) return value;
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
  } catch {
    text = String(value);
  }
  return new Error(text);
}

export const errors = {
  /** Report the error this request caught, so a response of 500 or above is
   *  filed with the error's name, message and stack. */
  report(error: unknown): ErrorReportResult {
    try {
      const slot = slots()?.caughtError;
      if (!isRef(slot) || (slot.value !== null && slot.value !== undefined)) return { noted: false };
      slot.value = asError(error);
      return { noted: true };
    } catch {
      return { noted: false };
    }
  },

  /** Mark this request as test traffic for the error rollup. */
  markTest(): ErrorMarkTestResult {
    try {
      const slot = slots()?.testTraffic;
      if (!isRef(slot)) return { marked: false };
      slot.value = true;
      return { marked: true };
    } catch {
      return { marked: false };
    }
  },
};
