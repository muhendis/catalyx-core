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
}
