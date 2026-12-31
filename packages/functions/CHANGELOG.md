# `@run402/functions` changelog

## Unreleased

## 4.39.0 (2026-12-31)

- **`auth.account.getSecurity()` carries the name the identity provider gave.** Its `user` has `displayName` and `avatarUrl` beside the actor's fields: the name and picture of the Google account, or the name Apple gives at an app's first sign-in, and `null` when the account has none. It is what the provider holds, so offer the name to be corrected.
- **A statement that ran out of time says so.** On Run402 Cloud, `db().sql()` and `adminDb().sql()` throw `R402DbError` with `remote_code: "SQL_STATEMENT_TIME_LIMIT"` and the limit at `err.body.details.limit_ms` for a statement stopped at its time limit (15 s on `db()` and with `readOnly`, else 300 s). It was `VALIDATION_FAILED`, like a syntax error. The code is the gateway's, so every published version receives it.

## 4.38.0 (2026-12-24)

- **A run nobody is waiting for can step aside.** `functions.runs.create` takes `priority: "background"`: while the project has a normal run due, its background runs wait, so a batch queued all at once no longer holds up the run a person is waiting for. Omitted, a run is `"normal"`, as before. The run's handle says which it is (`priority`). Priority orders runs only within one project, never stops a run under way, and promises no start time; give a run that is useless late an `expiresAt`. Needs a gateway that knows it (from 24 Dec 2026); an older one runs every run as normal.

## 4.37.0 (2026-12-23)

- **`sqlBatch(statements, { readOnly: true })` on `adminDb()` and `db()`.** Every transaction of the batch runs `READ ONLY` (`read_only: true` on `/sql/batch`): a write in it answers `DATABASE_READ_ONLY`, and the gateway stops the batch after 15 seconds. Like a read-only `sql()`, a read-only batch with no answer after 17 seconds is sent once more on a new connection. Needs a gateway that accepts `read_only` on a batch (from 23 Dec 2026; an older one answers 400).

## 4.36.0 (2026-12-23)

- **No platform call outlives the function.** Every call the package makes to the platform gives up one second before Lambda would stop the function and throws `Run402CallTimeoutError` (`code: "R402_CALL_TIMEOUT"`) naming the call (`POST /projects/v1/prj_…/sql`), how long it waited and how many times it was sent. A call that never answered used to wait out the whole function, which then died with only "Task timed out" to say why. Needs a function deployed by a gateway that passes the deadline (from 23 Dec 2026); elsewhere calls behave as before.
- **`sql(query, params, { readOnly: true })` on `adminDb()` and `db()`.** The statement runs in a `READ ONLY` transaction (`read_only: true`): the database refuses a write in it with `403 DATABASE_READ_ONLY`, and the gateway stops it after 15 seconds instead of 300. Because it can change nothing, a read-only call with no answer after 17 seconds (a stalled connection, never a slow query) is sent once more on a new connection, within the function's time. Mark the reads a page waits on.

## 4.35.0 (2026-12-23)

- **One email can go without the platform's footer.** `email.send` takes `footer_policy: "none"` (or `"run402_transparency"`), in raw and template mode, for that message alone: a mailbox that sends an agent's letters can also send what a person wrote, without "Sent by an AI agent via run402.com" under it. Omitted, the mailbox's own `footer_policy` applies. On the prototype tier `"none"` is refused with `FOOTER_POLICY_TIER_REQUIRED`.

## 4.34.0 (2026-12-21)

- **`uploadFile` waits out a deploy's write pause.** While a deploy takes its pre-migration snapshot, the gateway pauses a project's uploads for a moment and answers `503 PROJECT_WRITES_PAUSED` with `Retry-After: 1`. `uploadFile` used to reject on the first such answer, so a file opened during the pause failed. Now any call to the handler (the open, a read, fresh URLs, the completion) that answers a 503 saying to retry is sent again, with the same backoff and number of tries as a part, at least as long as the server asks. A sign to retry is a `Retry-After` header, `details.retry_after_seconds` or the code `PROJECT_WRITES_PAUSED`. A 503 with none of them still rejects at once. `uploads.handler` now passes the gateway's `Retry-After` on, and `Run402UploadError` carries it as `retryAfter`.

## 4.32.0 (2026-12-18)

- **`verifyWebhook` checks a signature under another header.** `{ header: "X-Colony-Signature-256" }` reads the signature from that header (any case, and only that one) in the same scheme: `t=<unix>,v1=<hex>` over `${t}.${rawBody}`, HMAC-SHA256. A receiver of another sender's webhooks signed this way no longer writes its own check. Omitted, the header is `Run402-Signature`, as before.

## 4.31.0 (2026-12-18)

- **`email.getRaw(message_id, { mailbox? })` reads a message's raw bytes.** The message as received or sent, RFC 822 (`message/rfc822`), as a `Uint8Array`, from the mailbox named or the one a read uses by default; a refusal throws `Run402ApiError`. A function that keeps an inbound message whole, attachments included, no longer calls the mailbox route itself.
- **`assets.list` hands back `has_more` and `reset`.** The result is `{ blobs, next_cursor, has_more, reset }`, as the gateway answers: `has_more` is false on the last page, and `reset: true` says the cursor sent was unusable (issued for another sort, or malformed) and the page is the listing's first again. The helper used to drop both, so a caller paging by `next_cursor` alone could not tell a restarted listing from the next page. A gateway that sends neither gives `has_more: next_cursor !== null` and `reset: false`.

## 4.30.0 (2026-12-18)

- **Read and cancel runs and jobs.** `functions.runs.get(run_id)` and `functions.runs.cancel(run_id)` (also on a handler's `ctx.functions.runs`) read and cancel a function run of the project and return its handle. The new `jobs.get(job_id)` and `jobs.cancel(job_id)` do the same for a managed job (`ManagedJob`). They need no active function run. A refusal throws `Run402FunctionRunPlatformError` (runs) or `Run402ApiError` (jobs), with the gateway's `status` and `code`.

## 4.29.0 (2026-12-18)

- **`email` sends from the mailbox you name, and reads mail.** `email.send` takes `mailbox` (a slug or `mbx_…` id) and `from_address`, in raw and template mode; a name no mailbox has throws `EmailConfigurationError` `MAILBOX_NOT_FOUND`, and a named mailbox that cannot send throws `MAILBOX_NOT_SEND_READY`, both before any send. New `email.listMailboxes()`, `email.list({ mailbox?, limit?, after?, direction? })` (one page: `{ messages, has_more, next_cursor }`) and `email.get(message_id, { mailbox? })`, typed with the platform's field names (`EmailMailbox`, `EmailMessage`, `EmailMessagePage`, `EmailListOptions`, `EmailReadOptions`). A read needs no mailbox that can send, so a suspended mailbox's mail stays readable. `EmailConfigurationError` is now exported. An app that wrote its own mailbox client for any of this can drop it.

- **`uploadFile` runs in Node too, takes a `name`, and ships its types.** `@run402/functions/browser/upload.js` works in Node 18+ as it is, with a Blob from `fs.openAsBlob` (read part by part), an absolute `endpoint` and `headers`, so a script sends a file through an app's `uploads.handler` with the same client a page uses, instead of writing its own. New option `name`, the name sent to the handler (default `file.name`); a file with neither rejects with `code: "invalid_options"` before any request, where a nameless Blob used to reach the handler and get 400. The module ships `browser/upload.d.ts` (`uploadFile`, `UploadOptions`, `UploadProgress`, `UploadError`, `UploadedAsset`), named in the package's `exports`, so a TypeScript caller needs no declaration of its own. Since the gateway no longer signs a `Content-Type` into a `single` upload's URL (the stored asset takes the declared type), a client of your own needs no type on its PUT; the README says it must still stop retrying a part storage keeps refusing.

## 4.27.2 (2026-12-09)

- **Docs: which `details.field` an asset refusal carries.** The field names what the helper sent, not the option written: `assets.put`'s `metadata` and `exifPolicy` are refused as the headers `x-run402-asset-metadata` and `x-run402-asset-exif-policy`, and `assets.list`'s `sort` and `filter.<key>` as the query parameters `sort` and `filter_<key>`. The `assets.put` and `assets.list` JSDoc and the README's `Run402ApiError` section now list the mapping. No behavior change.

- `CHANGELOG.md` ships in the package, and each release moves the `Unreleased` entries under that version's heading.

## 4.5.0 – 4.27.1

One heading for every release in this range: their entries were recorded together and are not split per version.

- **The helper hands function code the gateway's refusal, and checks nothing the gateway owns.** A refused call that threw a plain `Error` now throws the new exported `Run402ApiError` with `status`, `code` (`null` when the body was not JSON), `details` (on a validation refusal, `field` and its rule), `next_actions` and `body`: `assets.*`, `ai.*`, `cache.invalidate*`, mailbox discovery in `email`, and the `auth` account calls. Messages keep their label and status (`Asset put failed (400): …`); what follows the status is now the envelope's `code` and `message`. Three read differently: mailbox discovery reads `Failed to discover mailbox (<status>): …` (was `Failed to discover mailbox: <text>`), an auth account call reads `auth request to <path> failed (<status>): …` (was `… failed: <status>`), and `cache.invalidate*` reads `cache.invalidate(<kind>) failed (<status>): …` (was `… failed: HTTP <status> <body>`); `ai.translate` and `ai.moderate` put the code in front of the message. `R402DbError`, `Run402FunctionRunPlatformError` and `CacheInvalidationHostForbiddenError` gain `details` and `next_actions`, and `R402SnapshotsError`'s `SNAPSHOTS_UNSUPPORTED` carries them. The helper now sends these values as given, and the gateway's 400 with `details.field` answers each on Run402 Cloud; on Run402 Core, which serves only some of these routes, the function-run checks and `assets.sign` (whose TTL and variant check Core gains here) answer the same, and the others are routes Core does not serve:
  - `assets.sign` / `signMany`: `ttl_seconds` (60 to 604800), `variant`, and the `signMany` item count (1 to 1000) and items;
  - `assets.put`: `metadata` keys, shape and 4 KB cap (`INVALID_ASSET_METADATA`) and `exifPolicy` (`INVALID_EXIF_POLICY`); the helper still refuses a value JSON cannot carry, such as a non-finite number;
  - `assets.list`: `sort` and `filter` keys and values (`INVALID_SORT`, `INVALID_FILTER_KEY`, `INVALID_FILTER_VALUE`);
  - `cache.invalidatePrefix`: the prefix's leading `/`;
  - `ai.generateImage`: `aspect` and a blank prompt;
  - `assets.createUpload` / `renewUpload`: the option checks (`sizeBytes`, `contentType`, `visibility`, `exifPolicy`, `sha256`, `immutable`, `owner`, `metadata`, `onComplete`), the `video` checks and `partNumbers` (`Run402UploadError`); a `ttlSeconds` outside 60 to 21600 is no longer refused by the helper and the gateway clamps it into that range;
  - `sqlBatch`: the 1 to 100 statement count and `transaction` (`R402DbError`);
  - function runs: `runAt` with a delay, an expiry not after the run time, and a negative delay (`Run402FunctionRunPlatformError`);
  - `repos.open(name).createToken`: `access` and `ttlSeconds` (`R402AppRepoError`);
  - `snapshots.create` / `restorePlan` / `restore`: `label`, `metadata` and `release` (`R402SnapshotsError`, `VALIDATION_FAILED`).

  A bare email as a tenant assertion's `user.id` is still refused by the helper (`R402_AUTH_TENANT_SUBJECT_INVALID`): the gateway judges it only after the function has returned, where function code would never see it.

  A caller that caught a local `Error` for one of these now gets the gateway's error instead, after one request. What the helper still refuses before a request is only what it alone knows (an argument's shape and type, its runtime state, a value JSON cannot carry), each throw marked `// local-check: <kind>` and held by a test.
- **`email.send` sends attachments and inline images.** `EmailRawOptions` gains `attachments?: EmailAttachment[]` (`{ filename, content_base64, content_type?, content_id? }`, the new exported `EmailAttachment`), passed to the mailbox route unchanged. An entry with `content_id` is an image shown inside the html body where it says `<img src="cid:<content_id>">`, so a forward keeps it. The helper checks nothing: the platform owns the limits and the rule that the html and the inline images agree, and its 400 is thrown as `Run402EmailPlatformError` with `code`, `details` and `next_actions`. A function no longer has to call the mailbox route itself to send a file. Inline images need Run402 Cloud; Run402 Core refuses `content_id` with 400.
- **`errors.report(err)` and `errors.markTest()`: why a request failed, and which requests are tests.** `report` notes a caught error in the request's error slot, so a response of 500 or above is filed with the error's name, message and stack (`kind: "uncaught"`) instead of as a status with no detail; the response is unchanged, a report on a response below 500 files nothing, and the first report of a request wins. `markTest` marks the request as test traffic: a group met only by test requests is `test_only` and announced on the feed as `error_fingerprints_observed_in_tests` instead of to the owner, until an ordinary request meets it. Both return a result (`{ noted }`, `{ marked }`) and never throw; outside the deployed function wrapper they return `false`. `RunRequestContext` declares the wrapper's `caughtError`, `routePattern` and `testTraffic` slots. New exported types `ErrorReportResult` and `ErrorMarkTestResult`. Needs Run402 Cloud's wrapper and error rollup.
- **`db().sqlBatch(statements, opts?)` and `adminDb().sqlBatch(statements, opts?)`: several statements in one request.** Both post 1 to 100 `{ sql, params? }` statements (each exactly one statement) to `POST /projects/v1/:project_id/sql/batch` and return its envelope, the new exported `SqlBatchResult`: `{ status: "ok" | "partial", schema, transaction, results, warnings }`, one `results[i]` per statement (`{ index, status: "ok", command, rows, row_count, fields }` or `{ index, status: "error", code?, message }`). `opts.transaction` is `"all"` (default: one transaction; a failing statement rolls back the batch and throws `R402DbError` with `remote_code: "SQL_BATCH_STATEMENT_FAILED"` and the index at `err.body.details.index`) or `"each"` (every statement commits on its own and the call returns, `status: "partial"` when any failed). `db().sqlBatch()` sends `as_actor: true`, the forwarded actor token and `group` exactly as `db().sql()` does, so every statement runs as the request's end user and the result carries `actor` and `role`; `adminDb().sqlBatch()` runs as the service role. One request, one database connection and one transaction where a `Promise.all` of `sql()` calls took one of each per statement. A batch that is not 1 to 100 statements is refused by the gateway (400, `details.field: "statements"`, thrown as `R402DbError`); a retryable refusal is waited out inside the same 8-second budget as `sql()`. Reads that depend on each other still belong in one statement (a join or a CTE). On Run402 Cloud the whole batch gets the time one statement gets (300 s; 15 s on `db()`): past it the gateway answers `SQL_BATCH_TIME_LIMIT`. New exported types `SqlBatchStatement`, `SqlBatchOptions`, `SqlBatchStatementResult`, `SqlBatchResult`. Needs a gateway with the batch route (Run402 Cloud).
- **A refused commit can be retried in the same request.** A `repo.commit` or `repo.revert` refused with `APP_REPO_CONFLICT` now moves the request's pinned commit to the head the refusal names (`details.head`), so the next read returns the content that refused it and the next commit is built on that commit. Before, every read after the refusal still came from the commit the request first read, and a retry was refused again for the same reason; a retry loop worked only in the next request. Any other error leaves the pin where it was.
- **A tool is a request the app already answers; several per file.** `ToolDeclaration` gains `name`, `method` (`GET`, `POST`, `PATCH`, `PUT`, `DELETE`) and `path` (with `{param}` segments filled from arguments), and the new `ToolDeclarations` type describes `export const tools = { <name>: { … } }` for several tools in one function file or Astro endpoint file. `ToolMethod` is exported. A `GET` tool is listed read-only unless it sets `annotations.readOnlyHint: false`. The export is read by deploy tooling (`run402 deploy`, `run402 up`, `@run402/sdk/node`, `@run402/astro`) and carried in the release as `functions.<name>.tools`; Run402 Cloud no longer reads function source for tools, so a deploy by a client that does not send `tools` gives the function none. Types only; nothing changes at runtime.

- **`db().sql(query, params?)`: SQL as the request's end user.** `db()` gains `sql()`, which posts the project's service key with `as_actor: true` and the request's forwarded actor token to `POST /projects/v1/:project_id/sql`, so the gateway runs the statement as that user under row-level security (role `authenticated`), or as `anon` when the request carries no actor (a scheduled function, an anonymous visitor), never silently as the service key. The answer is the same `AdminSqlResult` envelope as `adminDb().sql()` plus `actor: { user_id } | null` and `role: "authenticated" | "anon"`; the errors are the same (`R402_DB_SQL_ERROR`, a policy refusal with `status: 403` and `remote_code: "REST_PERMISSION_DENIED"`; `R402_DB_SQL_RESULT_SHAPE`), so a call moves off `adminDb().sql()` by changing one identifier. Without `RUN402_SERVICE_KEY` in the environment it throws before any request, naming the variable. `db(req)` is unchanged; `db({ request?, group? })` is the new option form, and `group` names the request's current group for tables declared `group_owns_rows`: sent as the `Run402-Group` header on every `from()` query and as the body's `group` on `sql()`; the policy narrows to that group and never widens. `AdminSqlResult` gains `statements` and `warnings` (the gateway always sent them) and the optional `actor` and `role`. New exported type `DbOptions`. Needs a gateway that accepts `as_actor` (Run402 Cloud).
- **A routed actor's `sessionId` is its session's id.** On a routed request, `auth.user()` / `auth.requireUser()` returned the request id (`req_…`) as `sessionId`, a new value on every request. It is now the id of the session Run402 Cloud resolved (the hosted session cookie, the native app session or the MCP grant), read from the gateway-signed actor envelope: the same on every request of that sign-in and equal to the `session_id` `auth.account.sessions.list()` reports. `auth.csrfToken()` and `auth.csrfField()` derive from it, so a form a function renders for `/auth/sign-out` or `/auth/account/*` (including `@run402/astro`'s `<UserButton />` and `<AccountSecurity />`) is accepted instead of refused. An envelope whose actor names no session is treated as malformed (anonymous, `R402_AUTH_ACTOR_HEADER_SPOOF`). A function bundled with an earlier version keeps verifying the envelope and gets the session id once it is deployed again. Needs a gateway that sends `actor.sessionId` (Run402 Cloud now).
- **`email.send` types a text-only message.** `EmailRawOptions` now requires a subject and at least one of `text` and `html`, as the mail route does; `html` was required, so a correct text-only send failed type-checking. It is now a type alias, not an interface. The request is unchanged.
- **`push.send` reaches the app's own phone app, and takes `data`.** The same call now reaches the devices a phone app registered with its native session on Run402 Cloud (through the project's Firebase key), counted against the same daily cap. `data` (string values, at most 2,048 bytes) goes to those devices as a data message, without the title or body, for the app's own code; browsers never receive it. `title` is optional when `data` is given, and such a message reaches phone apps only. `PushSendResult` gains `web_devices` and `native_devices` beside `devices`.
- **`repos.open(name).createToken({ access, ttlSeconds? })` and `revokeToken(tokenId)`: a credential for one app repo.** A function hands whoever needs git over one repo a short-lived `art1_` token, read or write, usable as the git password and on that repo's app-repo routes, and nothing else. `ttlSeconds` is 60 to 86400 (default 3600); the expiry never outlasts the service key that minted it. The token appears once, on `createToken`. The gateway refuses an invalid `access` or `ttlSeconds` (400 `VALIDATION_FAILED` with `details.field`, thrown as `R402AppRepoError`).
- **`assets.sign` / `assets.signMany` return CDN links, and `assets.delete` reports their revocation.** On Run402 Cloud a signed URL is now a CloudFront link signed for one object (it was an S3 presigned GET): any origin can read it (`Access-Control-Allow-Origin: *`, so WebGL and canvas can use a private photo), it answers `Range` with 206, and members viewing the same key share the edge cache. The call, its options and `AssetSignResult` are unchanged. Deleting or overwriting the key revokes its unexpired signed URLs at the edge; `AssetDeleteResult` gains `signed_url_revocation` (`{ status: "submitted" | "queued" }`, or `null` when no signed URL was outstanding).
- **`repo` and `repos` namespaces: the project's app repos.** `repo` is the `default` app repo; `repos.open(name)` returns a handle on another (no call), and `repos.create(name, { from? })`, `repos.list()` and `repos.delete(name, { confirm })` manage them (`confirm` must equal the name, checked before any request). A handle reads with `read(path)` / `readBytes(path)` / `readJson(path)` (each `null` when the file is absent) and `list(dir?)` (`[]` for an empty repo), writes with `commit(files, { message?, author?, parent? })` (a string is sent as `{ text }`, a `Uint8Array` as `{ base64 }`, `null` deletes, any other JSON value as `{ json }`) and `revert(commit, { message? })`, and reads history with `log({ path?, limit?, cursor? })` and `diff(from, to)`. Inside a request the first read pins the repo's head in the request context and later reads pass `at=<pinned>`, a commit is built on the pin (`base`), and a successful commit or revert moves the pin, so a request reads one commit and its own writes; `head()` returns the pin and `at(commit)` a read-only handle. `commit` and `revert` forward the request's `x-run402-actor-token`, so the platform records the signed-in user; reads never forward it. Calls use the service key against `/projects/v1/:project_id/app-repos` and throw the new `R402AppRepoError` with the gateway's `code`, `status`, `details`, `next_actions` and `body`. Needs Run402 Cloud; Run402 Core answers `APP_REPOS_UNSUPPORTED`.
- **`assets.list({ filter })` works again on Run402 Cloud.** The filter went out as dotted query params (`filter.is_image=true`), which the gateway now refuses with `400 INVALID_FILTER_KEY`, so every filtered list threw `Asset list failed (400)`. It now sends `filter_<key>` (`filter_is_image=true`), as `@run402/sdk` does. A function that filters its asset list has to be redeployed to bundle the fixed helper. The `AssetsListFilter` option bag is unchanged.
- **`assets.signMany(items, { ttl_seconds? })`: many signed URLs in one request.** Calls `POST /storage/v1/blobs/sign` with the service key; `items` is 1 to 1000 `{ key, variant? }`, and `AssetSignManyResult.items` answers them in order, each with `signed_url` or with `error` (`{ code: "RESOURCE_NOT_FOUND", message, details }`) for a key or variant the project lacks, beside one `expires_at` / `expires_in`. A server-rendered page of private photos signs its whole srcset set in one round trip instead of one `assets.sign` per URL. The gateway refuses a bad item count, a bad item, an unknown variant or a `ttl_seconds` outside 60 to 604800 (400 with `details.field`); a refused request throws `Run402ApiError` (`Asset sign failed (<status>): <code>: …`). It reads no `this`, so `assets.signMany` passes as a signer callback. Needs a gateway with `POST /storage/v1/blobs/sign`.
- **`assets.sign(key, { variant?, ttl_seconds? })`: deliver a private key, and a private image's variants.** Calls `POST /storage/v1/blob/:key/sign` with the service key and returns `AssetSignResult` (`{ signed_url, expires_at, expires_in, variant? }`). With `variant` (`"thumb" | "medium" | "large" | "display_jpeg"`) the URL is for that encoded variant instead of the original, answering with the variant's own content type, so a members-only site serves the pre-encoded WebP ladder of a private photo instead of re-encoding and re-uploading its own. A key without that variant throws `Asset sign failed (404): RESOURCE_NOT_FOUND: …`; the gateway refuses an unknown variant or a `ttl_seconds` outside 60 to 604800 (400 with `details.field`, thrown as `Run402ApiError`). Needs a gateway with the sign route's `variant` field.
- **`email.send` failures keep the gateway's error envelope.** A rejected send now throws the new exported `Run402EmailPlatformError` with `code`, `status`, `details`, `next_actions`, and `body` from the gateway response, instead of a plain `Error` that kept only the message. `message` is unchanged (`Email send failed (<status>): <gateway message>`).
- **`events.emit` answers `EVENTS_UNSUPPORTED` on Run402 Core.** On a host that does not serve the project event feed, `events.emit` throws `Run402EventsPlatformError` with `code: "EVENTS_UNSUPPORTED"` instead of a bare `not_found`, matching `SNAPSHOTS_UNSUPPORTED` and `PUSH_UNSUPPORTED`.
- **`Run402Push.subscribe()` called from a tap always re-confirms.** The once-a-day skip now applies only to calls made outside a user gesture (`navigator.userActivation.isActive` false or absent), such as the start-up call; a "Notify me" tap re-confirms with the platform every time, so a phone replaced by its user's 11th signs back up from the button at once instead of a day later.
- **`push` namespace: web push notifications to the app's users' phones.** `push.send({ title, body?, url?, tag?, to?: { user_id } })` posts to `/projects/v1/:project_id/push/messages` with the service key and resolves `PushSendResult` (`{ message_id, status: "queued" | "no_subscribers", devices, next_actions? }`); omit `to` to reach every phone signed up to the project. Failures throw the new `Run402PushError` with the gateway's `code` (`VALIDATION_FAILED`, `QUOTA_EXCEEDED` with `details: { resource: "push_deliveries_per_day", used, limit, resets_at }`, `RATE_LIMITED`, `AUTH_REQUIRED`, `FORBIDDEN`), `status`, `details`, `next_actions`, and `body`. The package now ships `browser/push.js` (`window.Run402Push.subscribe / unsubscribe / status`) and `browser/push-sw.js` (the service worker; apps with their own add `importScripts("/_run402/push-sw.js")`), exported as `@run402/functions/browser/push.js` and `@run402/functions/browser/push-sw.js`, which Run402 Cloud serves at `/_run402/push.js` and `/_run402/push-sw.js` on every app host. Needs Run402 Cloud; Run402 Core answers `PUSH_UNSUPPORTED`.
- **`getRoutedPaymentContext` reports a Lightning payment (kychee-com/run402-private tenant-lnbtc-priced-routes).** A route priced on `lightning` / `lightning-testnet` settles over x402 `exact` on `lnbtc`; the payment context then carries `amountMsat` (the invoice amount in millisatoshis, read from `x-run402-payment-amount-msat`) beside `amountUsdMicros`, and `payer` is `null` because a Lightning payment has no payer address. An EVM payment is unchanged. Needs Run402 Cloud.
- **`events.emit` takes a `severity` (kychee-com/run402-private event-attention-rules).** `events.emit(type, payload?, { idempotencyKey?, severity? })` sends `severity` (`"info" | "notice" | "warn" | "critical"`, type `EventSeverity`) unchanged; omitted sends nothing and the gateway stores `info`. `EventEmitResult` carries the stored `severity`. Routing rules filter on it. Needs Run402 Cloud.
- **`assets.list` rows carry URLs, and `assets.delete(key)` (kychee-com/run402-private#814).** Each `AssetListRow` now carries the `AssetRef` URL fields the gateway builds with the same rule as `put`: `immutable`, `url`, `immutable_url`, `cdn_url`, `cdn_immutable_url`, and for encoded images `variant_spec_version`, `display_url`, `display_immutable_url`, `variants`, plus `blurhash_data_url` and `asset_schema`; fields an older gateway does not send are omitted. `assets.delete(key)` calls `DELETE /storage/v1/blob/:key` with the service key and returns `AssetDeleteResult` (`{ deleted, key, revoked_immutable_refs, cache_invalidation }`); the key's immutable and variant URLs are revoked, and a missing key throws `Asset delete failed (404)`. Needs Run402 Cloud for the list URL fields.
- **`auth.grants.list()` and `auth.grants.revoke(id)`: the signed-in user's connected AI assistants (kychee-com/run402-private#820).** `list()` returns `AuthGrant[]` (`{ id, client_id, client_name, verified_host, created_at, last_used_at, expires_at, scopes }`), the live OAuth grants MCP clients hold on this app; `revoke(id)` ends one and returns `{ revoked }` (false for an id that is not a live grant of this user). Both act only on the caller's own grants in the project and throw `AuthRequiredError` when anonymous. A revoked client's next MCP call answers 401 with `WWW-Authenticate`. Needs Run402 Cloud (`GET /auth/v1/account/grants`, `POST /auth/v1/account/grants/revoke`); Run402 Core does not serve the MCP endpoint yet.
- **`auth.sessions.createResponseFromIdentity` signs a user in with their identity from another Run402 app (kychee-com/run402-private#815).** Pass `{ provider: "oidc", proof: { kind: "oidc_jwt", token, nonce? }, createUser?, returnTo? }`, where `token` is the `id_token` the other app's authorization server returned to this app's OAuth client. The returned Response carries the session-mint directive; Run402 Cloud verifies the token (a Run402 app issuer, audience a client metadata document URL on this app's host, nonce), keys the user by the issuer and subject, never links by email, and answers `{ ok, user }` or a 303 to `returnTo` with the session cookie. Errors: `R402_AUTH_SESSION_BRIDGE_UNVERIFIED`, `R402_AUTH_UNKNOWN_IDENTITY`, `R402_AUTH_IDENTITY_LINK_CONFLICT`. The `wallet` and `custom` providers, which called a route that never existed, are removed and throw `R402_AUTH_SESSION_BRIDGE_UNVERIFIED`.
- **`snapshots` namespace (kychee-com/run402-private#801).** `snapshots.create({ label, metadata })`, `list`, `get`, `delete`, `restorePlan(id, { release })`, `restore(id, confirm, { release })`, and `getRestore(snapshotId, restoreId)` manage the function's own project's restore points with its service key. `restore` returns the restore handle without waiting (a restore can outlast a function's timeout) and never restores auth identities; labels and metadata live outside the project's database, so the list survives restores. Failures throw the new `R402SnapshotsError` with the gateway `code` and `next_actions`; the gateway judges label and metadata (`VALIDATION_FAILED` with `details.field`). Needs Run402 Cloud with snapshot service-key access; Run402 Core answers `SNAPSHOTS_UNSUPPORTED` (#9).

## 4.4.0 (2026-09-25)

- **`ToolDeclaration` type.** Type-only exports `ToolDeclaration`, `ToolInputSchema`, and `ToolAnnotations` describe the static `export const tool = { description, title?, input, annotations? }` that makes a routed function an MCP tool of its app on Run402 Cloud (`https://<host>/_run402/mcp`). The README documents the declaration, its deploy-time rules and error codes, and how auth gates carry over. Run402 Core does not serve the endpoint yet (#7, #8).

## 4.3.0 (2026-09-23)

- **`adminDb()` uses the project-scoped routes.** `adminDb().from()` calls `/projects/v1/:project_id/rest/*` and `adminDb().sql()` calls `/projects/v1/:project_id/sql`, replacing `/admin/v1/rest/*` and `/projects/v1/admin/:project_id/sql`, which Run402 Cloud is retiring. Both send `Run402-Client: surface="function", function="<name>"` so the platform can tell which function of a project still calls a retiring route. The `adminDb` API is unchanged. Needs a gateway that serves the new routes (Run402 Cloud now; Run402 Core in this release).
- Correct auth examples to use `auth.user()` and distinguish cookie sessions, direct API tokens and application roles. The tarball smoke executes the packaged README identity example.

## 4.2.0 (2026-09-17)

### Fixed

- **`adminDb().sql()` return type corrected** — the declaration claimed
  `Promise<Record<string, unknown>[]>` (a bare row array) but the runtime has
  always returned the gateway envelope
  `{ status, schema, rows, row_count, fields }` verbatim. The type now
  matches reality via the new exported `AdminSqlResult` interface
  (snake_case `row_count` — the wire contract; the previously documented
  camelCase `rowCount` never existed at runtime). Code written against the
  old array type was already broken at runtime; code that (correctly) read
  `.rows` is unaffected.
- **`adminDb().sql()` now guards the result shape** — a 2xx response whose
  body is not the `{ rows: [...] }` envelope (a bare array, `{ ok: true }`,
  a non-array `rows`, a primitive) throws `R402DbError` with the new code
  `R402_DB_SQL_RESULT_SHAPE` (`status` = the HTTP status, `body` = the full
  parsed body, `trace_id` lifted when the body carries one) instead of
  resolving to something a caller would silently iterate as "empty". The
  message names only the top-level type / keys of what came back
  (`SQL result shape (200): expected envelope { rows: [...] }, got
  array(length=2)`), never the body, so it stays fingerprint-stable. The
  `.sql()` JSDoc now shows the `const { rows, row_count } = await
  adminDb().sql(q, params)` destructuring, states that `RETURNING` rows land
  in `rows` and `row_count` is the affected count, and documents that an
  omitted or EMPTY `params` array sends the query as `text/plain` with no
  parameter binding (so `$1` placeholders fail server-side).

### Added

- `Actor.amr` / `Actor.amrTimes` now document and regression-test the
  `email_code` authentication-method reference. The value passes through
  unchanged and remains distinct from `passkey` freshness. The `magic_link`
  email-template docs now cover link-only, code-only, and both-mode variables.
- **`payment.fulfilled(response)`** — declare that a receipt-enabled priced
  routed function committed its business result. The helper requires a fresh,
  platform-confirmed x402 context, emits only the private fixed
  `service_delivered` directive, and fails closed for unpriced, unsettled,
  expired, or direct invocations.
- **`events` namespace** — `events.emit(type, payload?, {idempotencyKey?})`
  writes a fact into the project's cursored event feed (the
  `internal.project_events` outbox), readable back via
  `GET /projects/v1/:project_id/events?source=app`, `run402 events`, and
  every other feed consumer. Service-key context; own-project only. `type`
  must be flat snake_case (`/^[a-z][a-z0-9_]{2,63}$/`); platform-registered
  type names are reserved. Grammar and reservation are validated
  **server-side only** — the client sends `type` verbatim and surfaces the
  gateway's 400 as a thrown error rather than pre-validating or masking it.
  `idempotencyKey` is a **durable** dedup identity (the gateway dedupes on
  `(project_id, idempotency_key)` forever, not a short-lived retry-window
  token) — pass it on any at-least-once code path. Non-2xx responses throw
  the new structured `Run402EventsPlatformError` (`code`, `status`,
  `details`, `next_actions`, `body`), mirroring the `R402DbError` /
  `Run402FunctionRunPlatformError` passthrough pattern: the gateway owns
  vocabulary/quota policy, this SDK never re-implements or masks it.
  Companion to the gateway's `app-events-emit-lane` change
  (kychee-com/run402-core#3).
- **`R402DbError`** — the `db()` / `adminDb()` helpers now throw a structured
  error (exported class + `R402DbErrorCode` type) instead of a bare `Error`.
  Stable SDK codes `R402_DB_SQL_ERROR` (`adminDb().sql()`) and
  `R402_DB_QUERY_ERROR` (the `QueryBuilder`); `status`, `trace_id`,
  `remote_code`, and the full `body` ride on properties. The `message` is now
  a low-cardinality template (`SQL error (402): QUOTA_EXCEEDED` for a coded
  envelope; legacy verbatim shape for non-JSON bodies) so error monitors group
  DB failures by kind instead of by a per-event trace id. Catch-sites should
  branch on `err.code` / `err.status` / `err.trace_id` rather than parsing the
  message. (D10 companion to the gateway's release-error-rollup fingerprinting.)
- Runtime request context now exposes `idempotencyKey` from
  `x-run402-idempotency-key`. Paid function calls and durable function runs
  can read the same platform key for downstream side-effect dedupe.
- `getRoutedPaymentContext()` and `routedHttp.paymentContext()` read the
  confirmed x402 payment attached to Run402 Cloud priced routed function requests,
  including the additive `idempotencyKey`, `deduplicated`, and `delivery` fields.
  `paymentId` remains the canonical tenant-side dedupe identity. Run402 Core itself
  continues to omit payment context.
- `auth.user()` / `auth.requireUser()` now expose `actor.is_test === true`
  for Run402 tenant test-session users. The signed actor envelope and the
  short-lived SDK-minted DB JWT preserve the same watermark.

## 3.12.0 (2026-07-23)

### Added

- **`single()` and `maybeSingle()` terminal row modes on the query builder**
  (both `db(req).from()` and `adminDb().from()`). `single()` resolves the row
  object and throws on 0 or >1 rows; `maybeSingle()` resolves the row object
  or `null` and throws only on >1 rows. Violations throw `R402DbError` with
  `code: "R402_DB_QUERY_ERROR"`, `status: 406`, and fingerprint-stable
  messages (`single() got 0 rows` / `single() got multiple rows` /
  `maybeSingle() got multiple rows`). Terminal — call last in the chain; the
  return type narrows to `PromiseLike<Record<string, unknown>>` (or `| null`).
  Default array-returning behavior of un-moded chains is unchanged.
  (kychee-com/run402#508)

## 3.5.1

### Changed

- Move source-of-truth to the public `kychee-com/run402-core` repository.
- Update package metadata and license to Apache-2.0.
- No runtime behavior changes.

## 3.0.0 (paired with gateway v1.60 — `auth-aware-ssr`)

### Added

- **`auth.*` namespace** — the single canonical server-side auth surface.
  - `auth.user()` → `Actor | null`. Actor uses `id` (not `userId`) as the
    canonical public field, matching the Supabase / Clerk / Auth.js
    convention coding agents are trained on.
  - `auth.requireUser()` → throws `AuthRequiredError` (HTML requests get
    303 to `/auth/sign-in?returnTo=…` from the gateway).
  - `auth.requireRole(role)` / `auth.requireMembership(membership)` —
    typed-literal helpers that imply `requireUser` and return the user
    alongside the grant.
  - `auth.requireFresh({ maxAge, amr? })` — per-method freshness check
    that reads `Actor.amrTimes` not just flat `authTime`. A recent
    password proof does NOT satisfy `{amr: ["passkey"]}`.
  - `auth.fetch(input, init?)` — same-origin-only fetch with synchronous
    URL validation, `redirect: "manual"` default, no cookie forwarding,
    no actor-header forwarding to cross-origin redirect hops.
  - `auth.csrfToken()` / `auth.csrfField()` — double-submit token for
    hosted-auth forms (gateway is the authoritative verifier).
  - `auth.identities.link({provider, subject, proof})` — atomic
    nonce consumption + identity insert via the platform route.
  - `auth.sessions.createResponseFromIdentity({ provider, subject,
    proof, amr, createUser? })` — custom identity proof bridge. No
    raw-userId mint exposed.
  - `auth.sessions.endResponse()` — sign-out, revokes + clears cookie.

- **`Actor` type** carries `{ id, projectId, sessionId, email,
  emailVerified, authTime, amr, amrTimes }`. No `roles` / `memberships`
  field (privileged authorization goes through gate helpers).

- **SDK proxy + sentinel exports** — hallucinated names produce
  `R402_AUTH_UNKNOWN_EXPORT` with a structured fix-it:
  - `auth.protect`, `auth.getUser`, `auth.signIn`, `auth.logout`,
    `auth.middleware`, `auth.getSession`, … (proxy on the `auth` object).
  - Bare-name ESM imports `getSession`, `currentUser`, `getCurrentUser`,
    `getServerSession` are exported as throwing-sentinel functions —
    excluded from public docs, present so they fail loudly when the
    `run402 doctor` source scanner and the ESLint rule both miss.

- **Actor-context envelope verification at runtime.** The SSR Lambda
  runtime verifies the gateway-signed `X-Run402-Actor-Context` envelope
  in `runWithContext` BEFORE exposing actor data via `auth.*`. Failure
  → request becomes anonymous + `R402_AUTH_ACTOR_HEADER_SPOOF` log.
  HMAC-SHA256 with `kid` rotation; `exp = iat + 60s` cap; bound to
  method/host/path/project/request_id so envelopes can't be replayed
  cross-route.

- **Typed error subclasses** for framework-level catches:
  `Run402AuthError`, `AuthRequiredError`, `InsufficientRoleError`,
  `InsufficientMembershipError`, `FreshnessRequiredError`,
  `FetchAbsoluteUrlError`, `PrerenderedError`, `UnknownExportError`,
  `SessionBridgeUnverifiedError`, `IdentityLinkConflictError`,
  `UnknownIdentityError`.

### Notes

- Pre-launch posture: no compat path with prior SDK shapes that read
  `localStorage.wl_session` in browsers. Browser sessions are opaque
  server-side handles backed by `internal.sessions`; the cookie
  `__Host-Http-r402_session=v1.<session_id>.<secret>` carries no
  client-readable identity.
- Existing `getUser()` (JWT-based, returns `{ id, role, email }`) is
  preserved in v3.0 for in-flight cutover. Use `auth.user()` for new
  code; the legacy export will be removed once Kychon migrates.
- The DB-side actor-context propagation (`set_config('run402.user_id', …,
  true)` for RLS) lands when the PostgREST proxy translates the cookie
  actor context to claims. SDK-side `db()` is unchanged in v3.0; the
  `run402.current_user_id()` / `current_project_id()` / `current_session_id()`
  / `current_authz_version()` helpers ship in v1.60 of the gateway and
  return NULL safely when no setting is bound.

## Unreleased (paired with gateway v1.50 — `asset-metadata-and-image-intrinsics`)

### Added

- **`AssetPutOptions.metadata`** — per-key caller-provided metadata. Flat
  object; values must be `string | number | boolean | string[]`. Serialized
  size cap: 4 KB. Validated client-side before the HTTP call so bad shapes
  surface as `Error("INVALID_ASSET_METADATA: …")` rather than gateway 400s.
  Last-write-wins on re-upload — omitting `metadata` clears any prior value.
- **`AssetPutOptions.exifPolicy`** (`'keep' | 'strip'`, default `'keep'`) —
  EXIF policy applied to the indexed `image_exif` JSONB. `'keep'` stores the
  full EXIF object; `'strip'` keeps only the allowlist (camera_make /
  camera_model / lens_model / exposure_time / f_number / iso / focal_length
  / datetime_taken|digitized|modified). Original CAS bytes are NEVER mutated
  under either policy.
- **`assets.list(opts)`** — new method for listing project blobs.
  - `opts.prefix` — key-prefix filter (existing behavior).
  - `opts.limit` (default 100), `opts.cursor` — keyset pagination.
  - `opts.sort` — `'key:asc'` (default, legacy), `'createdAt:asc'`,
    `'createdAt:desc'`.
  - `opts.filter` — indexed predicates only: `uploadedBy`, `tag`, `format`,
    `isImage`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`. Unknown
    filter keys throw `INVALID_FILTER_KEY` before the HTTP call.
  - Returns `{ blobs: AssetListRow[]; next_cursor: string | null }`.
- **`AssetRef` top-level fields** (matching the flat shape variants change
  already shipped for `width_px` / `height_px` / `blurhash`):
  - `metadata: Record<string, string | number | boolean | string[]> | null`
  - `image_format: string | null`
  - `image_info: ImageInfo | null` (descriptive: has_alpha, color_space,
    animated, frame_count, bit_depth, orientation)
  - `image_exif: Record<string, unknown> | null` (snake_case keys,
    policy-filtered per `image_exif_policy`)
  - `image_exif_policy: 'keep' | 'strip' | null`
- **`AssetListRow`** type for `assets.list` results (same flat shape).
- **`ImageInfo`** exported type.
- **`AssetsListOptions` / `AssetsListResult` / `AssetsListSort` /
  `AssetsListFilter`** exported types.

### Wire details

- `assets.put` now ALWAYS sends `x-run402-asset-exif-policy: keep|strip`
  (default `keep`). The metadata header `x-run402-asset-metadata` is sent
  only when `opts.metadata` is supplied (URL-safe base64 JSON; matches the
  gateway's header-decode pipeline exactly).
- `assets.list` issues `GET /storage/v1/blobs` with `apikey` (service-key)
  auth.

### Compatibility

- Fully backward-compatible. Existing `assets.put` calls without
  `metadata` / `exifPolicy` opts produce identical wire output to the prior
  release except for the additional `x-run402-asset-exif-policy: keep`
  header (which the gateway treats identically to its absence).
- The new `AssetRef` fields are emitted as `undefined` (omitted) for
  non-image uploads, matching the variants change's convention for
  `width_px` / `height_px` / `blurhash`. `metadata` IS emitted as `null`
  when absent (callers reading metadata don't need to disambiguate
  undefined vs null).
