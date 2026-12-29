# Changelog

## Unreleased

## 0.8.41 (2026-12-29)

- Carries every trigger that is not a schedule as the release declares it, the new `app_repo_push` (a function that checks a push to an app repo) among them.

## 0.8.39 (2026-12-23)

- Pins `@run402/functions` 4.37.0: `sqlBatch(…, { readOnly: true })`.

## 0.8.38 (2026-12-23)

- Pins `@run402/functions` 4.36.0: every platform call has a deadline, and `sql(…, { readOnly: true })`.

## 0.8.37 (2026-12-23)

- Pins `@run402/functions` 4.35.0, whose `email.send` takes `footer_policy` for one message.

## 0.8.36 (2026-12-21)

- Pins `@run402/functions` 4.34.0. Its `uploadFile` waits out a project's write pause (a 503 that says to retry), and `uploads.handler` passes the gateway's `Retry-After` on.

## 0.8.29 (2026-12-09)

- `CHANGELOG.md` ships in the package, and each release moves the `Unreleased` entries under that version's heading.

## 0.8.28 and earlier

One heading for every release up to this one: their entries were recorded together and are not split per version.

- Depend on `@run402/functions` 4.25.0 (`errors.report` and `errors.markTest`).
- A function's MCP tools (`functions.*.tools[]`, `@run402/release`) are part of a plan's identity: the target release digest covers them, a change to tools alone is a new release and not a no-op, and an empty list is the same release as none. Core carries tools in its releases and serves no MCP endpoint.

- Consume the canonical Vite/Astro/hexadecimal static cache classifier from `@run402/release` 0.6.0; retained-public eligibility and one-hour deadlines are unchanged.

- Add the retained-static lookup port and public-entry eligibility contract. Core's Postgres activation adapters retain previously public non-HTML paths for one origin hour, with current routes/files taking precedence and no invented archive history. Add real HTTP conformance for public aliases, source identity, private-path denial and expiry.
