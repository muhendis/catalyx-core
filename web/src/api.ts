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
