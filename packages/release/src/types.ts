import type {
  CANONICALIZATION_VERSION,
  PLANNER_SEMANTICS_VERSION,
  PORTABLE_RELEASE_STATE_VERSION,
  RELEASE_SPEC_VERSION,
  STATIC_MANIFEST_VERSION,
  FACT_PROTOCOL_VERSION,
} from "./versions.js";

export type ReleaseSpecVersion = typeof RELEASE_SPEC_VERSION;
export type PortableReleaseStateVersion = typeof PORTABLE_RELEASE_STATE_VERSION;
export type StaticManifestVersion = typeof STATIC_MANIFEST_VERSION;
export type FactProtocolVersion = typeof FACT_PROTOCOL_VERSION;
export type CanonicalizationVersion = typeof CANONICALIZATION_VERSION;
export type PlannerSemanticsVersion = typeof PLANNER_SEMANTICS_VERSION;

export interface ContentRefHex {
  sha256: string;
  size: number;
  contentType?: string;
  integrity?: string;
}

export type FileSet = Record<string, ContentRefHex>;

export type PublicPathMode = "implicit" | "explicit";
export type StaticCacheClass = "html" | "immutable_versioned" | "revalidating_asset";
export type StaticCacheClassSource =
  | "declared"
  | "inferred_html"
  | "inferred_sha_filename"
  | "downgraded"
  | "legacy";
export type StaticManifestAuthority =
  | "implicit_file_path"
  | "explicit_public_path"
  | "route_static_alias";
export type StaticManifestMethod = "GET" | "HEAD";

export interface PublicStaticPathSpec {
  asset: string;
  cache_class?: StaticCacheClass;
}

export interface SitePublicPathsSpec {
  mode: PublicPathMode;
  replace?: Record<string, PublicStaticPathSpec>;
}

export type SiteSpec = (
  | { replace?: FileSet; patch?: never }
  | { patch?: { put?: FileSet; delete?: string[] }; replace?: never }
) & {
  public_paths?: SitePublicPathsSpec;
};

export interface MigrationSpec {
  id: string;
  checksum: string;
  sql?: string;
  sql_ref?: ContentRefHex;
  transaction?: "required" | "none";
}

export interface RoleGateSpec {
  table: string;
  idColumn: string;
  roleColumn: string;
  allowed: string[];
  cacheTtl?: number;
  onDeny?: "envelope" | "redirect";
  signInPath?: string;
}

/** The methods a tool call can send. */
export const SUPPORTED_TOOL_METHODS = ["GET", "POST", "PATCH", "PUT", "DELETE"] as const;
export type ToolHttpMethod = typeof SUPPORTED_TOOL_METHODS[number];

/** MCP tool annotations. The names are MCP's own; hints only, they grant nothing. */
export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/**
 * One MCP tool of an app, as a release carries it on the function that
 * answers it. A tool names a request the function already answers: a method
 * and a path. Deploy tooling reads it from an export beside the handler; the
 * release is its only carrier.
 */
export interface FunctionToolSpec {
  /** Unique in the release. A function's single tool may omit it: it is then the function's name. */
  name?: string;
  title?: string;
  /** What the tool does, for the model choosing it. 1 to 1024 characters. */
  description: string;
  /** JSON Schema of the arguments; its root `type` is `"object"`. */
  input: Record<string, unknown>;
  annotations?: ToolAnnotations;
  /** Defaults to `POST`. */
  method?: ToolHttpMethod;
  /**
   * The path the call is sent to; a `{param}` segment is filled from the
   * argument of that name. Omitted, the tool is bound to its function's one
   * exact `POST` route.
   */
  path?: string;
}

/** A tool as a materialized release holds it: named, with its method. */
export interface PortableFunctionTool {
  name: string;
  title?: string;
  description: string;
  input: Record<string, unknown>;
  annotations?: ToolAnnotations;
  method: ToolHttpMethod;
  path?: string;
}

export interface FunctionSpec {
  runtime: "node22";
  entrypoint?: string;
  source?: ContentRefHex;
  files?: FileSet;
  config?: { timeoutSeconds?: number; memoryMb?: number };
  triggers?: FunctionTriggerSpec[];
  /** The function's MCP tools. As with `triggers`, omitted means none. */
  tools?: FunctionToolSpec[];
  schedule?: string | null;
  deps?: string[];
  requireAuth?: boolean;
  requireRole?: RoleGateSpec | null;
  class?: "ssr" | "standard" | "run";
  capabilities?: string[];
}

export interface FunctionTriggerRunSpec {
  event_type: string;
  payload?: Record<string, unknown>;
  retry?: Record<string, unknown>;
  expires_after_seconds?: number;
}

export interface FunctionScheduleTriggerSpec {
  id: string;
  type: "schedule";
  cron: string;
  timezone?: string;
  misfire_policy?: "skip";
  overlap_policy?: "allow";
  run: FunctionTriggerRunSpec;
}

export type EmailTriggerEvent = "reply_received" | "delivery" | "bounced" | "complained";

export interface FunctionEmailTriggerSpec {
  id: string;
  type: "email";
  mailbox: string;
  events: EmailTriggerEvent[];
  run: FunctionTriggerRunSpec;
}

/**
 * Runs the function once per commit to an app repo's `main` that changes a
 * path starting with one of `paths` (every path when omitted). Prefixes are
 * matched with `startsWith`, so `people` also matches `peoplex.json`; write
 * `people/` for the directory. The repo need not exist yet. `repo: "*"` means
 * every repo of the project, those created later included; the run's
 * `payload.event.repo_name` names the repo committed to.
 */
export interface FunctionAppRepoTriggerSpec {
  id: string;
  type: "app_repo";
  repo: string;
  paths?: string[];
  run: FunctionTriggerRunSpec;
}

/**
 * Makes the function the push check of an app repo: a write to the repo that
 * is not made with the project's own service key is put to the function
 * before `main` moves, and lands only if it answers `{ accept: true }`.
 * `repo: "*"` means every repo of the project, those created later included.
 * The function is called directly, so the trigger takes no `run`.
 */
export interface FunctionAppRepoPushTriggerSpec {
  id: string;
  type: "app_repo_push";
  repo: string;
}

export type FunctionTriggerSpec =
  | FunctionScheduleTriggerSpec
  | FunctionEmailTriggerSpec
  | FunctionAppRepoTriggerSpec
  | FunctionAppRepoPushTriggerSpec;

export type DetectSource = "accept-language" | `cookie:${string}`;

export interface I18nSpec {
  defaultLocale: string;
  locales: string[];
  detect?: DetectSource[];
  unknownLocalePolicy?: "reject" | "pass-through";
}

export const SUPPORTED_HTTP_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;

export type HttpMethod = (typeof SUPPORTED_HTTP_METHODS)[number];

export const SUPPORTED_ROUTE_PRICING_NETWORKS = [
  "mainnet",
  "testnet",
] as const;

export type RoutePricingNetwork = (typeof SUPPORTED_ROUTE_PRICING_NETWORKS)[number];

export interface RoutePricingSpec {
  mode: "always";
  amount_usd_micros: number;
  pay_to: "org_default_payout";
  networks?: RoutePricingNetwork[];
  receipt?: "on_fulfillment";
  /** Opt-in x402 Bazaar discovery metadata for this priced route. */
  discovery?: RoutePricingDiscovery;
}

export type RouteDiscoveryBodyType = "json" | "form-data" | "text";

/**
 * What a caller sends. A GET/HEAD/DELETE route describes query parameters;
 * a POST/PUT/PATCH route describes its body (`body_type` required).
 */
export interface RoutePricingDiscoveryInput {
  query_params_schema?: Record<string, unknown>;
  body_type?: RouteDiscoveryBodyType;
  body_schema?: Record<string, unknown>;
  example?: unknown;
}

export interface RoutePricingDiscovery {
  description: string;
  mime_type?: string;
  service_name?: string;
  tags?: string[];
  icon_url?: string;
  input?: RoutePricingDiscoveryInput;
  output?: { example?: unknown; schema?: Record<string, unknown> };
}

export interface FunctionRouteTarget {
  type: "function";
  name: string;
}

export interface StaticRouteTarget {
  type: "static";
  file: string;
}

/**
 * Serves a file from an app repo's latest `main` commit. For a prefix pattern
 * `path` is a directory prefix ("" = repo root; canonical form ends in `/`)
 * and the part matched by `*` is appended to it; for an exact pattern `path`
 * is required and names the file. GET/HEAD only, never priced. `requireAuth`
 * and `requireRole` gate it exactly as they gate a function.
 */
export interface RepoRouteTarget {
  type: "repo";
  repo: string;
  path?: string;
  requireAuth?: boolean;
  requireRole?: RoleGateSpec | null;
}

export type RouteTarget = FunctionRouteTarget | StaticRouteTarget | RepoRouteTarget;

export interface RouteSpec {
  pattern: string;
  methods?: HttpMethod[];
  target: RouteTarget;
  pricing?: RoutePricingSpec;
}

export type ReleaseSpecRoutes = null | {
  replace: RouteSpec[];
};

export interface AssetPutEntryWire {
  key: string;
  sha256: string;
  size_bytes: number;
  content_type?: string;
  visibility?: "public" | "private";
  immutable?: boolean;
  metadata?: Record<string, unknown>;
  exif_policy?: "keep" | "strip";
}

export interface AssetSyncPruneConfirmWire {
  base_revision: string;
  delete_set_digest: string;
  expected_delete_count: number;
}

export interface AssetSpecWire {
  put?: AssetPutEntryWire[];
  delete?: string[];
  sync?: {
    prefix: string;
    prune: true;
    confirm?: AssetSyncPruneConfirmWire;
  };
}

export interface ReleaseSpec {
  project: string;
  idempotency_key?: string;
  base?: { release: "current" | "empty" } | { release_id: string };
  database?: {
    migrations?: MigrationSpec[];
    expose?: unknown;
    zero_downtime?: boolean;
  };
  secrets?: {
    require?: string[];
    delete?: string[];
  };
  functions?: {
    replace?: Record<string, FunctionSpec>;
    patch?: { set?: Record<string, FunctionSpec>; delete?: string[] };
  };
  site?: SiteSpec;
  subdomains?: { set?: string[]; add?: string[]; remove?: string[] };
  routes?: ReleaseSpecRoutes;
  checks?: unknown;
  assets?: AssetSpecWire;
  i18n?: I18nSpec | null;
}

export interface RouteEntry {
  pattern: string;
  kind: "exact" | "prefix";
  prefix: string | null;
  methods: HttpMethod[] | null;
  target: RouteTarget;
  pricing?: RoutePricingSpec;
}

export interface MaterializedRoutes {
  manifest_sha256: string | null;
  entries: RouteEntry[];
}

export interface StaticManifestResponseMetadata {
  headers?: Record<string, string>;
}

export interface StaticManifestFileEntry {
  sha256: string;
  size: number;
  content_type: string;
  cache_class: StaticCacheClass;
  cache_class_source: StaticCacheClassSource;
  asset_path?: string;
  direct?: boolean;
  authority?: StaticManifestAuthority;
  route_id?: string;
  methods?: StaticManifestMethod[];
  response_metadata?: StaticManifestResponseMetadata;
}

export interface StaticManifestBuildEntry {
  public_path: string;
  asset_path: string;
  sha256: string;
  size: number;
  content_type?: string | null;
  cache_class?: StaticCacheClass | null;
  authority: StaticManifestAuthority;
  direct: boolean;
  route_id?: string;
  methods?: StaticManifestMethod[];
  response_metadata?: StaticManifestResponseMetadata;
}

export interface StaticManifest {
  version: StaticManifestVersion;
  public_path_mode?: PublicPathMode;
  files: Record<string, StaticManifestFileEntry>;
  spa_fallback?: string | null;
}

export interface StaticManifestMetadata {
  file_count: number;
  total_bytes: number;
  cache_classes: Record<string, number>;
  cache_class_sources: Record<string, number>;
  spa_fallback: string | null;
}

export interface PortableSitePath {
  path: string;
  content_sha256: string;
  size_bytes?: number;
  content_type: string;
}

export interface PortableFunctionEntry {
  name: string;
  code_hash: string;
  runtime: "node22";
  timeout_seconds: number;
  memory_mb: number;
  schedule: string | null;
  triggers?: FunctionTriggerSpec[];
  /** Present only when the function has tools; sorted by name. */
  tools?: PortableFunctionTool[];
  deps: string[];
  require_auth: boolean;
  require_role: RoleGateSpec | null;
  class?: "standard" | "ssr" | "run";
  capabilities?: string[];
}

export interface MaterializedI18n {
  defaultLocale: string;
  locales: string[];
  detect: string[];
  unknownLocalePolicy: "reject" | "pass-through";
}

export interface PortableMigrationEntry {
  migration_id: string;
  checksum_hex: string;
  transaction: "default" | "none";
}

export interface PortableReleaseState {
  state_version: typeof PORTABLE_RELEASE_STATE_VERSION;
  site: { paths: PortableSitePath[] };
  static_manifest: StaticManifest | null;
  functions: PortableFunctionEntry[];
  secrets: { keys: string[] };
  subdomains: { names: string[] };
  routes: MaterializedRoutes;
  migrations: PortableMigrationEntry[];
  i18n: MaterializedI18n | null;
}

export interface PlannerSemantics {
  releaseSpecVersion: typeof RELEASE_SPEC_VERSION;
  materializedStateVersion: typeof PORTABLE_RELEASE_STATE_VERSION;
  canonicalizationVersion: typeof CANONICALIZATION_VERSION;
  plannerSemanticsVersion: typeof PLANNER_SEMANTICS_VERSION;
  factProtocolVersion?: "run402.release_facts.v1";
  legacySnapshotVersion?: 0 | 1;
}
