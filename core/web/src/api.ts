export interface ApiResult {
  status: number;
  body: unknown;
  /** Round-trip time in milliseconds. */
  ms: number;
  /** The API's id for this request (header x-request-id), the key to its log lines (D58). */
  requestId?: string;
}

/** Calls the same-origin API with the access token. Never throws on HTTP errors. */
export async function callApi(path: string, accessToken: string): Promise<ApiResult> {
  const started = performance.now();
  const res = await fetch(path, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
  const text = await res.text();
  const ms = Math.round(performance.now() - started);
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* errors from an ingress or router can be plain text */
  }
  return { status: res.status, body, ms, requestId: res.headers.get("x-request-id") ?? undefined };
}

/** Body of GET /api/admin/status (core/api/src/main.rs, admin_status). */
export interface AdminStatus {
  environment: string;
  version: string;
  commit: string;
  core: { api: string; keycloak_jwks: string; keycloak_jwks_keys?: number; keycloak_jwks_error?: string | null };
  gateway?: { loaded: boolean; published: number; waiting: number; error: string | null };
}

/** `ok`; `down`: part of this install and its check failed; `off`: not part of it, or not checked here (the summary says why). */
export type SystemState = "ok" | "down" | "off";

/** One system the platform runs on (core/api/src/systems.rs, D71). */
export interface SystemInfo {
  id: "api" | "keycloak" | "gateway" | "database" | "kubernetes" | "kubeflow" | "models" | "litellm" | "observability";
  name: string;
  group: "core" | "addon";
  purpose: string;
  state: SystemState;
  /** One plain sentence, for everyone. */
  summary: string;
  /** How long the check took; null when nothing was asked. */
  latency_ms: number | null;
  /** The public address a person opens; admins only, null otherwise. */
  url: string | null;
  /** Label and value pairs; admins only, empty otherwise. */
  details: [string, string][];
}

/** Body of GET /api/systems: always every system, in a fixed order; kept for 15 s by the API. */
export interface SystemsStatus {
  checked_at: string;
  systems: SystemInfo[];
}

/** Sends a JSON request to the same-origin API (POST, PUT, DELETE). Never throws on HTTP errors. */
export async function sendApi(method: "POST" | "PUT" | "DELETE", path: string, accessToken: string, body?: unknown): Promise<ApiResult> {
  const started = performance.now();
  const res = await fetch(path, {
    method,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* plain text from a proxy */
  }
  return {
    status: res.status,
    body: parsed,
    ms: Math.round(performance.now() - started),
    requestId: res.headers.get("x-request-id") ?? undefined,
  };
}

/** The message of an API error body ({"message": ...}), or the HTTP status. A server error carries
 *  the request's reference, so a person can quote it and an operator can find its log lines. */
export function errorText(r: ApiResult): string {
  const ref = r.status >= 500 && r.requestId ? ` (reference ${r.requestId})` : "";
  const b = r.body as { message?: string; error?: string; required_role?: string } | null;
  if (b && typeof b === "object") {
    if (b.message) return b.message + ref;
    if (b.required_role) return `Needs the role ${b.required_role}`;
    if (b.error) return `${b.error} (HTTP ${r.status})${ref}`;
  }
  return `HTTP ${r.status}${ref}`;
}

/** A service behind the API gateway (core/api/src/gateway.rs, Service). */
export interface GatewayService {
  name: string;
  path: string;
  audience: string;
  url: string;
  requestsPerMinute: number;
  timeoutSeconds: number;
  status: "pending" | "approved";
  origin: "values" | "app";
  description: string | null;
  owner: string | null;
  requestedAt: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
}

/** An access token (D48): a Keycloak client a program gets its JWTs with; its secret is shown only once. */
export interface Credential {
  name: string;
  /** The program's client id, cred-<name>. */
  clientId: string;
  description: string | null;
  services: string[];
  owner: string | null;
  createdAt: string | null;
  expiresAt: string | null;
  /** When the program last got a JWT with it. */
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokedReason: string | null;
  /** Its own limit; 0 = none (the apps' limits still apply). */
  requestsPerMinute: number;
  status: "active" | "expired" | "revoked";
}

/** What a program needs (POST /api/credentials and .../secret): the secret only this once. */
export interface Issued {
  credential: Credential;
  clientId: string;
  clientSecret: string;
  tokenUrl: string;
}

/** What the Playground hands over: a program's client, to try. */
export interface TryClient {
  clientId: string;
  clientSecret: string;
  service: string;
}

// ------------------------------------------------------------------ workspaces (D57, core/api/src/workspaces)

/** A plan's limits (core/api/src/workspaces/mod.rs, Limits). CPU and sizes are Kubernetes quantities. */
export interface WsLimits {
  notebooksPerPerson: number;
  runningPerPerson: number;
  cpuPerNotebook: string;
  memoryPerNotebook: string;
  gpuPerNotebook: number;
  homeSize: string;
  sharedSize: string;
  totalCpu: string;
  totalMemory: string;
  totalGpu: number;
  totalNotebooks: number;
  /** Image keys offered. */
  images: string[];
}

/** An exception sets only some limits; the rest come from the plan. */
export type WsLimitsPatch = Partial<WsLimits>;

/** The workspace's ResourceQuota: Kubernetes' hard limits and what is in use. */
export interface WsQuota {
  hard?: Record<string, string>;
  used?: Record<string, string>;
}

export interface Workspace {
  name: string;
  displayName: string;
  kind: "personal" | "team";
  namespace: string;
  /** The caller's role: owner (personal), lead, member, viewer, or admin (sees every workspace). */
  role: string;
  state: "creating" | "ready" | "failed" | "archived" | "deleting" | "deleted";
  stateReason: string | null;
  plan: string;
  kubeflowUrl: string;
  // Console only
  owner?: string | null;
  createdAt?: string;
  members?: WsMember[];
  quota?: WsQuota | null;
  awaitingDeletion?: number;
}

export interface WsNotebook {
  name: string;
  namespace: string;
  ownerSub: string | null;
  /** The owner's email. */
  owner: string | null;
  kind: "jupyter" | "vscode";
  image: string;
  imageKey: string | null;
  cpu: string | null;
  memory: string | null;
  gpu: number;
  status: "running" | "starting" | "stopping" | "stopped" | "error";
  message: string | null;
  url: string;
  createdAt: string | null;
  volumes: string[];
  /** The caller's own notebook (people's list only). */
  mine?: boolean;
  /** The workspace (console list only). */
  workspace?: string;
}

export interface WsMember {
  workspaceId: number;
  personSub: string;
  username: string;
  email: string | null;
  role: "owner" | "lead" | "member" | "viewer";
  homePvc: string;
  state: "active" | "left" | "offboarded";
}

export interface WsImage {
  key: string;
  name: string;
  kind: "jupyter" | "vscode";
  image: string;
  enabled: boolean;
  sort: number;
}

export interface WsPlan {
  id: number;
  name: string;
  kind: "personal" | "team";
  limits: WsLimits;
  updatedAt: string;
}

export interface WsException {
  id: number;
  workspaceId: number;
  workspace: string;
  personSub: string | null;
  personName: string | null;
  limits: WsLimitsPatch;
  reason: string;
  setBy: string;
  until: string | null;
  createdAt: string;
}

export interface WsDeletion {
  id: number;
  kind: "workspace" | "home";
  workspace: string;
  namespace: string;
  personName: string | null;
  /** Why it is on the list: user-disabled, user-deleted, left-team, team-archived, requested. */
  reason: string;
  note: string | null;
  requestedBy: string;
  requestedAt: string;
  state: "pending" | "approved" | "deleted" | "kept" | "cancelled";
  firstApprover: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  /** The volumes that would be deleted (open requests only). */
  volumes?: { name: string; size: string }[];
}

export interface WsSettings {
  fourEyes: boolean;
  homeStorageClass: string;
  sharedStorageClass: string;
  sharedAccessMode: "ReadWriteOnce" | "ReadWriteMany";
  quotaOverhead: { cpu: string; memory: string; storage: string; volumes: number };
}

export interface WsAuditEntry {
  id: number;
  at: string;
  actor: string;
  action: string;
  target: string;
  detail: unknown;
}

const UNITS: Record<string, number> = {
  m: 1e-3, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15,
  Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50,
};

/** A Kubernetes quantity as a number (CPU in cores, sizes in bytes); NaN when it is not one. */
export function quantity(q: string | null | undefined): number {
  const m = /^([0-9.]+)(m|k|M|G|T|P|Ki|Mi|Gi|Ti|Pi)?$/.exec((q ?? "").trim());
  if (!m) return NaN;
  return Number(m[1]) * (m[2] ? UNITS[m[2]] : 1);
}

/** Bytes for people: 8 GiB, 512 MiB. */
export function bytesText(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 2 ** 40) return `${+(n / 2 ** 40).toFixed(1)} TiB`;
  if (n >= 2 ** 30) return `${+(n / 2 ** 30).toFixed(1)} GiB`;
  return `${Math.round(n / 2 ** 20)} MiB`;
}

/** CPU for people: 0.5 CPU, 2 CPU. */
export function cpuText(n: number): string {
  return Number.isFinite(n) ? `${+n.toFixed(2)} CPU` : "—";
}

// ------------------------------------------------------------------ app hosting (D75, /api/v1/apps)

export type AppProtocol = "http" | "grpc" | "mcp" | "a2a";
/** Read from Kubernetes on every call (core/api/src/hosting/objects.rs, app_status). */
export type AppStateName = "missing" | "stopped" | "deploying" | "running" | "degraded" | "failed" | "unknown";

/** One version of an app: what its pods run (core/api/src/hosting/mod.rs, Spec). */
export interface AppSpec {
  image: string;
  port: number;
  cpu: string;
  cpuLimit?: string;
  memory: string;
  gpu: number;
  minReplicas: number;
  maxReplicas: number;
  /** Percent of the request; null: not on CPU. */
  targetCpu: number | null;
  targetMemory?: number;
  /** Seconds the autoscaler waits before it removes replicas. */
  scaleDownSeconds: number;
  /** Answers 200 once ready; without it, ready is the port accepting connections. */
  healthPath?: string;
  /** Prometheus metrics, on a port of their own (never public). */
  metricsPath?: string;
  metricsPort?: number;
  /** Through the gateway, all callers together. */
  requestsPerMinute: number;
  env: Record<string, string>;
  secretEnv: string[];
  /** The platform services it may connect to (D84); everything else is closed. */
  connections?: AppConnection[];
}

export type AppConnection = "litellm" | "keycloak";

export interface HostedApp {
  name: string;
  team: string;
  namespace: string;
  protocol: AppProtocol;
  description: string | null;
  revision: number;
  image: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  status: { state: AppStateName; reason: string | null; revision: number | null; ready: number; wanted: number };
  gateway: { path: string; status: "pending" | "approved" | "missing" };
}

/** A team the caller may see apps of, with what its apps may use. */
export interface AppTeam {
  name: string;
  displayName: string;
  role: "lead" | "member" | "viewer" | "admin";
  state: Workspace["state"];
  namespace: string;
  registries: string[];
  plan: { cpu: string; memory: string; gpu: number };
}

export interface AppPod {
  name: string;
  revision: number | null;
  phase: string;
  ready: boolean;
  restarts: number;
  reason: string | null;
  startedAt: string | null;
}

export interface AppEvent {
  type: string;
  reason: string;
  message: string;
  object: string;
  count: number | null;
  at: string | null;
}

export interface AppRevision {
  revision: number;
  spec: AppSpec;
  note: string | null;
  createdBy: string;
  createdAt: string;
}

/** GET /api/v1/apps/<name>. */
export interface AppDetail extends HostedApp {
  role: AppTeam["role"];
  spec: AppSpec | null;
  revisions: AppRevision[];
  pods: AppPod[];
  events: AppEvent[];
}
