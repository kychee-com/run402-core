import { apiErrorFromResponse } from "./api-error.js";
import { config } from "./config.js";
import { platformFetch } from "./platform-fetch.js";

interface EmailRawEnvelope {
  to: string;
  /**
   * Blind copies: one address or up to 5. Each receives the same message, no
   * header of any copy names them, and each counts as one send against the
   * project's email limits. The platform validates them; Core refuses them.
   */
  bcc?: string | string[];
  subject: string;
  from_name?: string;
  /**
   * The mailbox to send from: a slug or `mbx_…` id of this project's mailboxes.
   * Omitted: the project's `default_outbound_mailbox_id`. A name no mailbox has
   * throws `EmailConfigurationError` `MAILBOX_NOT_FOUND` before any send.
   */
  mailbox?: string;
  /**
   * Send as another address: the mailbox's own, one of its plus addresses, or,
   * from a custom domain's catch-all, any local part no mailbox owns. Passed
   * through unchanged; the platform refuses an address the mailbox may not use
   * (`FROM_ADDRESS_NOT_ALLOWED`), and the result names the address used.
   */
  from_address?: string;
  /**
   * The footer under this message alone: `"none"` leaves out the platform's line
   * "Sent by an AI agent via run402.com", for a message a person wrote;
   * `"run402_transparency"` adds it. Omitted, the mailbox's own `footer_policy`
   * applies. `"none"` on the prototype tier is refused
   * (`FOOTER_POLICY_TIER_REQUIRED`), and nothing is sent.
   */
  footer_policy?: "run402_transparency" | "none";
  /**
   * Files sent with the message, passed to the platform unchanged. An entry
   * naming `content_id` is an inline image, shown in the body where the html
   * says `<img src="cid:<content_id>">`. The platform owns every rule (how
   * many, how large, which types, and that the html and the inline images
   * agree) and answers a mistake with a 400 that this helper throws as
   * `Run402EmailPlatformError`, with its `code`, `details` and `next_actions`.
   */
  attachments?: EmailAttachment[];
  template?: never;
  variables?: never;
}

/** A file sent with a raw message: its bytes in base64. */
export interface EmailAttachment {
  filename: string;
  content_base64: string;
  /** The file's MIME type. Optional: an inline image without one takes the type its bytes show. */
  content_type?: string;
  /** Makes this an inline image, shown in the html as `cid:<content_id>`. */
  content_id?: string;
}

/** A raw message: a subject and at least one of `text` and `html`. */
export type EmailRawOptions = EmailRawEnvelope &
  ({ html: string; text?: string } | { html?: string; text: string });

export interface EmailTemplateOptions {
  to: string;
  /** Blind copies, as on {@link EmailRawOptions.bcc}. */
  bcc?: string | string[];
  template: string;
  variables?: Record<string, string>;
  from_name?: string;
  /** The mailbox to send from, as on {@link EmailRawOptions.mailbox}. */
  mailbox?: string;
  /** The address to send as, as on {@link EmailRawOptions.from_address}. */
  from_address?: string;
  /** This message's footer, as on {@link EmailRawOptions.footer_policy}. */
  footer_policy?: "run402_transparency" | "none";
  subject?: never;
  html?: never;
  text?: never;
}

export type EmailSendOptions = EmailRawOptions | EmailTemplateOptions;

export interface EmailSendResult {
  message_id?: string;
  id?: string;
  mailbox_id?: string;
  from_address?: string;
  /** The blind copies the message went to (lower-cased, each `status: "sent"`); absent when it had none. */
  bcc?: Array<{ address: string; status: string; bounce_type: string | null }>;
  [key: string]: unknown;
}

/** One of the project's mailboxes, as `GET /mailboxes/v1` lists it. */
export interface EmailMailbox {
  mailbox_id: string;
  slug?: string;
  address?: string;
  status?: string;
  is_default_outbound?: boolean;
  is_auth_sender?: boolean;
  can_send?: boolean;
  send_blocked_reason?: string | null;
  [key: string]: unknown;
}
type MailboxSummary = EmailMailbox;

/** A message of a mailbox, sent or received, with the platform's own field names. */
export interface EmailMessage {
  message_id: string;
  mailbox_id: string;
  direction: "inbound" | "outbound";
  template: string | null;
  to_address: string | null;
  from_address: string | null;
  subject: string | null;
  body_text: string | null;
  /** `sent`, `delivered`, `bounced`, `complained` for a sent message; `received` for an inbound one. */
  status: string;
  created_at: string;
  attachments_meta?: Array<{ filename: string; content_type: string; size_bytes: number; content_id?: string }> | null;
  bcc?: Array<{ address: string; status: string; bounce_type: string | null }>;
  /** Inbound only: every address of this mailbox the message was delivered to. */
  delivered_to?: string[];
  /** Inbound only: the message of this mailbox it answers, by its thread; null when it is in no known thread. */
  in_reply_to_id?: string | null;
  /** On `email.get` only: the messages that answer this one, oldest first. */
  replies?: EmailMessage[];
  [key: string]: unknown;
}

/** One page of a mailbox's messages, newest first. Pass `next_cursor` as `after` for the next. */
export interface EmailMessagePage {
  messages: EmailMessage[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface EmailReadOptions {
  /** A slug or `mbx_…` id. Omitted: the default outbound mailbox, else the project's only mailbox. */
  mailbox?: string;
}

export interface EmailListOptions extends EmailReadOptions {
  /** 1 to 200; the platform's default is 50. */
  limit?: number;
  /** The `next_cursor` of the page before. */
  after?: string;
  /** One direction only; omitted, both. */
  direction?: "inbound" | "outbound";
}

interface MailboxListResponse {
  mailboxes?: MailboxSummary[];
  mailbox_settings?: {
    default_outbound_mailbox_id?: string | null;
    auth_sender_mailbox_id?: string | null;
  };
  provider_readiness?: {
    status?: string;
    provider?: string;
    reason?: string;
  };
  next_actions?: unknown[];
}

export class EmailConfigurationError extends Error {
  constructor(
    message: string,
    public code:
      | "AMBIGUOUS_MAILBOX"
      | "DEFAULT_MAILBOX_REQUIRED"
      | "DEFAULT_MAILBOX_INVALID"
      | "PROVIDER_NOT_CONFIGURED"
      | "MAILBOX_NOT_FOUND"
      | "MAILBOX_NOT_SEND_READY",
    public details: Record<string, unknown> = {},
    public next_actions: unknown[] = [],
  ) {
    super(message);
    this.name = "EmailConfigurationError";
  }
}

/**
 * Structured error thrown by `email.send()` when the gateway rejects the send
 * (a non-2xx response from `POST /mailboxes/v1/:mailbox_id/messages`). A
 * faithful passthrough of the gateway's error envelope: `code`, `details` and
 * `next_actions` are kept exactly as returned, and `message` stays
 * human-readable (`Email send failed (<status>): <gateway message>`).
 *
 * `code` is the envelope's `code` (or its `error` when that is the only field),
 * or `email_platform_error` when the body carries neither.
 *
 * Branch on `err.code` / `err.status` / `err.details`, not on `message`.
 */
export class Run402EmailPlatformError extends Error {
  readonly code: string;
  readonly status: number;
  /** `details` from the gateway's error envelope, when present. */
  readonly details: Record<string, unknown> | undefined;
  /** `next_actions` from the gateway's error envelope, when present. */
  readonly next_actions: unknown[] | undefined;
  /** Full response body — parsed object, or `{ message: <raw text> }` when unparseable. */
  readonly body: unknown;

  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.name = "Run402EmailPlatformError";
    this.status = status;
    this.body = body;
    this.code = envelopeString(body, "code", "error") ?? "email_platform_error";
    this.details = envelopeDetails(body);
    this.next_actions = envelopeNextActions(body);
  }
}

function envelopeString(body: unknown, ...keys: string[]): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

function envelopeDetails(body: unknown): Record<string, unknown> | undefined {
  if (!body || typeof body !== "object") return undefined;
  const details = (body as Record<string, unknown>).details;
  return details && typeof details === "object" && !Array.isArray(details)
    ? (details as Record<string, unknown>)
    : undefined;
}

function envelopeNextActions(body: unknown): unknown[] | undefined {
  if (!body || typeof body !== "object") return undefined;
  const actions = (body as Record<string, unknown>).next_actions;
  return Array.isArray(actions) ? actions : undefined;
}

async function sendFailure(res: Response): Promise<Run402EmailPlatformError> {
  const text = await res.text();
  let body: unknown = {};
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = { message: text };
    }
  }
  const message = envelopeString(body, "message", "error") ?? (text || "Run402 rejected the email.");
  return new Run402EmailPlatformError(res.status, body, "Email send failed (" + res.status + "): " + message);
}

function canSend(mailbox: MailboxSummary): boolean {
  return mailbox.can_send !== false && mailbox.status !== "suspended" && mailbox.status !== "tombstoned";
}

async function gatewayRead<T>(path: string, what: string): Promise<T> {
  const res = await platformFetch(config.API_BASE + path, { headers: { Authorization: "Bearer " + config.SERVICE_KEY } });
  // gateway-refusal — the gateway's answer to a mailbox read, relayed as Run402ApiError
  if (!res.ok) throw await apiErrorFromResponse(res, what);
  return (await res.json()) as T;
}

const listMailboxes = () => gatewayRead<MailboxListResponse>("/mailboxes/v1", "Failed to discover mailbox");

/** The mailbox a slug or id names. A send also needs it able to send; a read does not. */
async function namedMailbox(selector: string, purpose: "send" | "read"): Promise<string> {
  const data = await listMailboxes();
  const mailboxes = data.mailboxes || [];
  const found = mailboxes.find((m) => m.mailbox_id === selector || m.slug === selector);
  if (!found) {
    // local-check: sdk_normalization — the helper resolves a slug from the list the gateway returned (its routes take ids)
    throw new EmailConfigurationError(
      `No mailbox of this project is named "${selector}"`,
      "MAILBOX_NOT_FOUND",
      { resource_kind: "mailbox", mailbox: selector, candidates: mailboxes.map(safeMailboxCandidate) },
      data.next_actions || createMailboxNextActions(),
    );
  }
  if (purpose === "send" && !canSend(found)) {
    // local-check: sdk_normalization — the helper reads the provider readiness the mailbox list reported
    if (isProviderBlocked(found, data)) throw providerConfigurationError(data, mailboxes);
    // local-check: sdk_normalization — the helper reads the send readiness the mailbox list reported
    throw new EmailConfigurationError(
      `The mailbox "${selector}" cannot send (${found.send_blocked_reason ?? found.status ?? "blocked"})`,
      "MAILBOX_NOT_SEND_READY",
      { resource_kind: "mailbox", mailbox: selector, candidate: safeMailboxCandidate(found) },
      data.next_actions || [],
    );
  }
  return found.mailbox_id;
}

/** A read's mailbox: the one named, else the default outbound, else the only one. */
async function readMailbox(selector: string | undefined): Promise<string> {
  if (selector) return namedMailbox(selector, "read");
  const data = await listMailboxes();
  const mailboxes = data.mailboxes || [];
  const id = data.mailbox_settings?.default_outbound_mailbox_id;
  if (id && mailboxes.some((m) => m.mailbox_id === id)) return id;
  if (mailboxes.length === 1) return mailboxes[0]!.mailbox_id;
  // local-check: sdk_normalization — the helper picks the mailbox to read from the list the gateway returned
  throw new EmailConfigurationError(
    mailboxes.length ? "Several mailboxes and no default: name one with { mailbox }" : "No mailbox configured for this project",
    mailboxes.length ? "AMBIGUOUS_MAILBOX" : "DEFAULT_MAILBOX_REQUIRED",
    { resource_kind: "mailbox", selection_purpose: "read", candidates: mailboxes.map(safeMailboxCandidate) },
    data.next_actions || (mailboxes.length ? defaultMailboxNextActions() : createMailboxNextActions()),
  );
}

export const email = (() => {
  let _mailboxId: string | null = null;

  async function _discoverMailbox(): Promise<string> {
    if (_mailboxId) return _mailboxId;
    const data = await listMailboxes();
    const mailboxes = data.mailboxes || [];
    const defaultOutboundId = data.mailbox_settings?.default_outbound_mailbox_id ?? null;
    if (defaultOutboundId) {
      const selected = mailboxes.find((mailbox) => mailbox.mailbox_id === defaultOutboundId);
      if (!selected || selected.can_send === false || selected.status === "suspended" || selected.status === "tombstoned") {
        if (selected && isProviderBlocked(selected, data)) {
          // local-check: sdk_normalization — the helper reads the provider readiness the mailbox list reported
          throw providerConfigurationError(data, mailboxes);
        }
        // local-check: sdk_normalization — the helper picks the sending mailbox from the list the gateway returned
        throw new EmailConfigurationError(
          "Configured default outbound mailbox is not send-ready",
          "DEFAULT_MAILBOX_INVALID",
          {
            resource_kind: "mailbox",
            selection_purpose: "default_outbound",
            default_mailbox_id: defaultOutboundId,
            candidates: mailboxes.map(safeMailboxCandidate),
          },
          data.next_actions || defaultMailboxNextActions(),
        );
      }
      _mailboxId = defaultOutboundId;
      return _mailboxId;
    }

    const sendReady = mailboxes.filter(canSend);
    if (sendReady.length === 0) {
      if (mailboxes.length > 0 && isProviderBlocked(mailboxes[0]!, data)) {
        // local-check: sdk_normalization — the helper reads the provider readiness the mailbox list reported
        throw providerConfigurationError(data, mailboxes);
      }
      // local-check: sdk_normalization — the helper picks the sending mailbox from the list the gateway returned
      throw new EmailConfigurationError(
        "No active mailbox configured for this project",
        "DEFAULT_MAILBOX_REQUIRED",
        {
          resource_kind: "mailbox",
          selection_purpose: "default_outbound",
          candidates: [],
        },
        data.next_actions || createMailboxNextActions(),
      );
    }
    if (sendReady.length > 1) {
      // local-check: sdk_normalization — the helper picks the sending mailbox from the list the gateway returned
      throw new EmailConfigurationError(
        "Multiple active mailboxes found; configure default_outbound_mailbox_id before calling email.send()",
        "AMBIGUOUS_MAILBOX",
        {
          resource_kind: "mailbox",
          selection_purpose: "default_outbound",
          candidates: sendReady.map(safeMailboxCandidate),
        },
        data.next_actions || defaultMailboxNextActions(),
      );
    }
    _mailboxId = sendReady[0]!.mailbox_id;
    return _mailboxId;
  }

  return {
    async send(opts: EmailSendOptions): Promise<EmailSendResult> {
      const mbxId = opts.mailbox ? await namedMailbox(opts.mailbox, "send") : await _discoverMailbox();
      const body: Record<string, unknown> = { to: opts.to };
      if (opts.bcc !== undefined) body.bcc = opts.bcc;
      if ("template" in opts && opts.template) {
        body.template = opts.template;
        body.variables = opts.variables || {};
      } else {
        body.subject = (opts as EmailRawOptions).subject;
        body.html = (opts as EmailRawOptions).html;
        if ((opts as EmailRawOptions).text) body.text = (opts as EmailRawOptions).text;
        if ((opts as EmailRawOptions).attachments !== undefined) body.attachments = (opts as EmailRawOptions).attachments;
      }
      if (opts.from_name) body.from_name = opts.from_name;
      if (opts.from_address) body.from_address = opts.from_address;
      if (opts.footer_policy !== undefined) body.footer_policy = opts.footer_policy;
      const res = await platformFetch(config.API_BASE + "/mailboxes/v1/" + mbxId + "/messages", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + config.SERVICE_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      // gateway-refusal — the gateway's answer to the send, relayed as Run402EmailPlatformError with its details and next_actions
      if (!res.ok) throw await sendFailure(res);
      return res.json() as Promise<EmailSendResult>;
    },

    /** The project's mailboxes, as the platform lists them. */
    async listMailboxes(): Promise<EmailMailbox[]> {
      return (await listMailboxes()).mailboxes || [];
    },

    /** One page of a mailbox's messages, newest first: `{ messages, has_more, next_cursor }`. */
    async list(opts: EmailListOptions = {}): Promise<EmailMessagePage> {
      const id = await readMailbox(opts.mailbox);
      const query = new URLSearchParams();
      if (opts.limit !== undefined) query.set("limit", String(opts.limit));
      if (opts.after) query.set("after", opts.after);
      if (opts.direction) query.set("direction", opts.direction);
      return gatewayRead<EmailMessagePage>(`/mailboxes/v1/${id}/messages?${query}`, "Failed to list messages");
    },

    /** One message of a mailbox, with the messages that answer it. */
    async get(messageId: string, opts: EmailReadOptions = {}): Promise<EmailMessage> {
      const id = await readMailbox(opts.mailbox);
      return gatewayRead<EmailMessage>(`/mailboxes/v1/${id}/messages/${encodeURIComponent(messageId)}`, "Failed to read message");
    },

    /** A message's raw RFC 822 bytes (`message/rfc822`), as received or sent: to keep an inbound message whole, attachments included. */
    async getRaw(messageId: string, opts: EmailReadOptions = {}): Promise<Uint8Array> {
      const id = await readMailbox(opts.mailbox);
      const res = await platformFetch(`${config.API_BASE}/mailboxes/v1/${id}/messages/${encodeURIComponent(messageId)}/raw`, {
        headers: { Authorization: "Bearer " + config.SERVICE_KEY },
      });
      // gateway-refusal — the gateway's answer to a raw message read, relayed as Run402ApiError
      if (!res.ok) throw await apiErrorFromResponse(res, "Failed to read raw message");
      return new Uint8Array(await res.arrayBuffer());
    },
  };
})();

function safeMailboxCandidate(mailbox: MailboxSummary): Record<string, unknown> {
  return {
    mailbox_id: mailbox.mailbox_id,
    slug: mailbox.slug,
    address: mailbox.address,
    status: mailbox.status,
    is_default_outbound: mailbox.is_default_outbound === true,
    is_auth_sender: mailbox.is_auth_sender === true,
    can_send: mailbox.can_send !== false,
    send_blocked_reason: mailbox.send_blocked_reason ?? null,
  };
}

function isProviderBlocked(mailbox: MailboxSummary, data: MailboxListResponse): boolean {
  return mailbox.send_blocked_reason === "provider_not_configured" ||
    mailbox.send_blocked_reason === "provider_misconfigured" ||
    data.provider_readiness?.status === "not_configured" ||
    data.provider_readiness?.status === "misconfigured";
}

function providerConfigurationError(data: MailboxListResponse, mailboxes: MailboxSummary[]): EmailConfigurationError {
  const status = data.provider_readiness?.status ?? "not_configured";
  return new EmailConfigurationError(
    status === "misconfigured"
      ? "Core outbound email provider is misconfigured"
      : "Core outbound email provider is not configured",
    "PROVIDER_NOT_CONFIGURED",
    {
      resource_kind: "email_provider",
      provider_readiness: data.provider_readiness ?? { status },
      candidates: mailboxes.map(safeMailboxCandidate),
    },
    data.next_actions || providerNextActions(),
  );
}

function defaultMailboxNextActions(): unknown[] {
  return [
    {
      type: "edit_request",
      method: "PATCH",
      path: "/mailboxes/v1/settings",
      auth: "service_key",
      why: "Set default_outbound_mailbox_id to the mailbox email.send() should use.",
      fields: { default_outbound_mailbox_id: "mbx_..." },
    },
  ];
}

function createMailboxNextActions(): unknown[] {
  return [
    {
      type: "edit_request",
      method: "POST",
      path: "/mailboxes/v1",
      auth: "service_key",
      why: "Create a mailbox before calling email.send().",
      fields: { slug: "notifications" },
    },
    ...defaultMailboxNextActions(),
  ];
}

function providerNextActions(): unknown[] {
  return [
    {
      type: "edit_request",
      path: "host environment",
      auth: "operator",
      why: "Configure the Core gateway outbound email provider before retrying email.send().",
      fields: { CORE_EMAIL_PROVIDER: "ses", CORE_EMAIL_FROM_DOMAIN: "example.com" },
    },
  ];
}
