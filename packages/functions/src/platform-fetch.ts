/**
 * Every call `@run402/functions` makes to the platform goes through
 * `platformFetch`, so no call can wait longer than the function lives
 * (functions-call-deadline).
 *
 * - **Deadline.** Inside a request whose wrapper knows when the function will
 *   be stopped (`deadlineAt` on the request context), a call that has had no
 *   answer by one second before then is abandoned. It throws
 *   `Run402CallTimeoutError` naming the call and how long it waited, instead
 *   of the function dying with nothing said.
 * - **A stalled read is sent once more.** A caller that marks a call safe to
 *   repeat passes `stallMs`. If no answer arrives in that time, the call is
 *   abandoned and sent once more, on a new connection, with whatever time is
 *   left. Only a call that cannot change anything is marked: a read-only SQL
 *   statement, which the gateway stops after 15 s, so 17 s without an answer
 *   is a stall, never a slow query.
 *
 * Outside a request, or under a wrapper that sets no deadline, a call without
 * `stallMs` behaves exactly like `fetch`.
 */

import { getCurrentContext } from "./runtime-context.js";

/** Left before the function is stopped, for the error to reach the caller and be logged. */
export const DEADLINE_MARGIN_MS = 1_000;
/** A second attempt with less time than this is not worth starting. */
export const MIN_RETRY_MS = 2_000;

export type CallTimeoutReason = "deadline" | "stall";

/** A platform call that had no answer in time. */
export class Run402CallTimeoutError extends Error {
  readonly code = "R402_CALL_TIMEOUT";
  /** The call: its method and path (`POST /projects/v1/prj_…/sql`). */
  readonly call: string;
  /** Milliseconds from the first attempt to giving up. */
  readonly waited_ms: number;
  /** How many times the call was sent. */
  readonly attempts: number;
  /** `deadline`: the function was about to be stopped. `stall`: no answer within the stall time, with no time left to try again. */
  readonly reason: CallTimeoutReason;
  readonly docs = "https://run402.com/errors/#R402_CALL_TIMEOUT";

  constructor(call: string, waitedMs: number, attempts: number, reason: CallTimeoutReason) {
    const why = reason === "deadline" ? "the function's time limit was about to end" : "no answer arrived";
    super(`${call} had no answer after ${waitedMs} ms (${attempts} attempt${attempts === 1 ? "" : "s"}): ${why}.`);
    this.name = "Run402CallTimeoutError";
    this.call = call;
    this.waited_ms = waitedMs;
    this.attempts = attempts;
    this.reason = reason;
  }
}

export interface PlatformFetchOptions {
  /** The call is safe to repeat: send it once more when no answer arrives in this many ms. */
  stallMs?: number;
}

function callName(input: string | URL, init: RequestInit | undefined): string {
  const method = (init?.method ?? "GET").toUpperCase();
  try {
    return `${method} ${new URL(String(input)).pathname}`;
  } catch {
    return `${method} ${String(input)}`;
  }
}

/** The moment, in epoch ms, by which a call must be given up; null when none is known. */
export function callDeadline(): number | null {
  const at = getCurrentContext()?.deadlineAt;
  return typeof at === "number" && Number.isFinite(at) ? at - DEADLINE_MARGIN_MS : null;
}

/**
 * `fetch`, bounded by the request's deadline, and sent once more after a stall
 * when `opts.stallMs` says the call is safe to repeat.
 */
export async function platformFetch(
  input: string | URL,
  init?: RequestInit,
  opts?: PlatformFetchOptions,
): Promise<Response> {
  const deadline = callDeadline();
  const stallMs = opts?.stallMs;
  if (deadline === null && stallMs === undefined) return fetch(input, init);

  const call = callName(input, init);
  const startedAt = Date.now();
  const maxAttempts = stallMs === undefined ? 1 : 2;

  for (let attempt = 1; ; attempt++) {
    const left = deadline === null ? Number.POSITIVE_INFINITY : deadline - Date.now();
    if (left <= 0) {
      // local-check: protects_local — the function itself is about to be stopped; nothing was asked of the gateway
      throw new Run402CallTimeoutError(call, Date.now() - startedAt, attempt - 1, "deadline");
    }
    const mayRetry = attempt < maxAttempts;
    const waitMs = mayRetry && stallMs !== undefined ? Math.min(stallMs, left) : left;
    const byStall = mayRetry && stallMs !== undefined && stallMs < left;

    const controller = new AbortController();
    let timedOut = false;
    const timer = Number.isFinite(waitMs)
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, waitMs)
      : null;
    const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;

    try {
      const res = await fetch(input, { ...init, signal });
      if (timer) clearTimeout(timer);
      return res;
    } catch (err) {
      if (timer) clearTimeout(timer);
      if (!timedOut) throw err;
      const now = Date.now();
      const remaining = deadline === null ? Number.POSITIVE_INFINITY : deadline - now;
      if (byStall && remaining >= MIN_RETRY_MS) continue;
      // local-check: protects_local — no answer came in time; the helper gives up before the function is stopped
      throw new Run402CallTimeoutError(call, now - startedAt, attempt, byStall ? "stall" : "deadline");
    }
  }
}
