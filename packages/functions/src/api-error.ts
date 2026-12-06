/**
 * The gateway's refusal, as function code receives it (functions-helper-errors,
 * "A gateway refusal reaches function code as Run402ApiError").
 *
 * Every call through `@run402/functions` that gets a non-2xx answer from the
 * gateway throws this, carrying the canonical envelope's own fields, so code
 * branches on `code` and `details.field` rather than on English:
 *
 * ```ts
 * import { assets, Run402ApiError } from "@run402/functions";
 *
 * try {
 *   await assets.sign(key, { ttl_seconds: 5 });
 * } catch (err) {
 *   if (err instanceof Run402ApiError && err.details.field === "ttl_seconds") { … }
 *   throw err;
 * }
 * ```
 *
 * `message` keeps the call's name and the status ("Asset put failed (400): …"),
 * as the helper's messages read before, so text matching keeps working.
 */
export class Run402ApiError extends Error {
  /** The HTTP status the gateway answered. */
  readonly status: number;
  /** The envelope's `code`, or null when the body carried none (not JSON, empty). */
  readonly code: string | null;
  /** The envelope's `details`: on a validation refusal, `field` and its rule. Always an object. */
  readonly details: Record<string, unknown>;
  /** The envelope's `next_actions`: what to do next, as the gateway says it. */
  readonly next_actions: unknown[];
  /** The parsed body, or the raw text when it was not JSON. */
  readonly body: unknown;

  constructor(status: number, message: string, body: unknown) {
    super(message);
    this.name = "Run402ApiError";
    this.status = status;
    const record = body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    this.code = typeof record.code === "string" ? record.code : null;
    this.details =
      record.details !== null && typeof record.details === "object" && !Array.isArray(record.details)
        ? (record.details as Record<string, unknown>)
        : {};
    this.next_actions = Array.isArray(record.next_actions) ? record.next_actions : [];
    this.body = body;
  }
}

/** The envelope's human summary, with its code in front as the helper's messages read before. */
function summary(body: unknown, text: string): string {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return text;
  const record = body as Record<string, unknown>;
  const msg =
    (typeof record.message === "string" && record.message) ||
    (typeof record.error === "string" && record.error) ||
    text;
  return typeof record.code === "string" ? `${record.code}: ${msg}` : msg;
}

/**
 * Read a refused response and build the error `label` names
 * (`"Asset put failed"` → `"Asset put failed (400): CODE: message"`).
 */
export async function apiErrorFromResponse(res: Response, label: string): Promise<Run402ApiError> {
  const text = await res.text().catch(() => "");
  let body: unknown = text;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return new Run402ApiError(res.status, `${label} (${res.status}): ${summary(body, text)}`, body);
}
