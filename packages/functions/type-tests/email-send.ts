// Compile-only: `npm run lint:functions` type-checks this file, and an unused @ts-expect-error fails it.
import type { EmailMessagePage, EmailSendOptions } from "../src/email.js";
import { email, EmailConfigurationError } from "../src/index.js";

const envelope = { to: "user@example.com", subject: "Hi" };

export const accepted: EmailSendOptions[] = [
  { ...envelope, text: "Hello" },
  { ...envelope, html: "<p>Hello</p>" },
  { ...envelope, html: "<p>Hello</p>", text: "Hello" },
  { to: "user@example.com", template: "welcome", variables: { name: "Ada" } },
];

// @ts-expect-error a raw message needs text or html
export const neither: EmailSendOptions = { ...envelope };

// @ts-expect-error a raw message needs a subject
export const noSubject: EmailSendOptions = { to: "user@example.com", text: "Hello" };

// @ts-expect-error a template message carries no raw body
export const templateAndBody: EmailSendOptions = { to: "user@example.com", template: "welcome", text: "Hello" };

// A send names its mailbox and the address it goes from, in raw and template mode alike.
export const named: EmailSendOptions[] = [
  { ...envelope, text: "Hello", mailbox: "letters", from_address: "ada@example.com" },
  { to: "user@example.com", template: "welcome", mailbox: "mbx_1" },
];

// A read names its mailbox and filters; a direction is one of two.
export const page = (): Promise<EmailMessagePage> => email.list({ mailbox: "letters", limit: 200, after: "m0", direction: "inbound" });
export const replyTo = async (): Promise<string | null | undefined> => (await email.get("m1")).in_reply_to_id;
// @ts-expect-error a direction is inbound or outbound
export const sideways = (): Promise<EmailMessagePage> => email.list({ direction: "sideways" });
export const refused = (err: unknown): boolean => err instanceof EmailConfigurationError && err.code === "MAILBOX_NOT_FOUND";
