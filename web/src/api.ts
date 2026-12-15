export interface ApiResult {
  status: number;
  body: unknown;
  /** Round-trip time in milliseconds. */
  ms: number;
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
  return { status: res.status, body, ms };
}

/** Body of GET /api/admin/status (api/src/main.rs, admin_status). */
export interface AdminStatus {
  environment: string;
  version: string;
  commit: string;
  core: { api: string; keycloak_jwks: string; keycloak_jwks_keys?: number; keycloak_jwks_error?: string | null };
  gateway?: { loaded: boolean; published: number; waiting: number; error: string | null };
}

/** Sends a JSON request to the same-origin API (POST, DELETE). Never throws on HTTP errors. */
export async function sendApi(method: "POST" | "DELETE", path: string, accessToken: string, body?: unknown): Promise<ApiResult> {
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
  return { status: res.status, body: parsed, ms: Math.round(performance.now() - started) };
}

/** The message of an API error body ({"message": ...}), or the HTTP status. */
export function errorText(r: ApiResult): string {
  const b = r.body as { message?: string; error?: string; required_role?: string } | null;
  if (b && typeof b === "object") {
    if (b.message) return b.message;
    if (b.required_role) return `Needs the role ${b.required_role}`;
    if (b.error) return `${b.error} (HTTP ${r.status})`;
  }
  return `HTTP ${r.status}`;
}

/** A service behind the API gateway (api/src/gateway.rs, Service). */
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
