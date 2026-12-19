import { InMemoryWebStorage, User, UserManager, WebStorageStateStore } from "oidc-client-ts";

/** Served by nginx from a ConfigMap, so one image works in every environment. */
export interface RuntimeConfig {
  environment: string;
  authority: string; // https://<identity-host>/realms/catalyx
  clientId: string; // catalyx-web
  roleClient: string; // catalyx-api
  namespace: string; // the namespace Catalyx is installed in; the platform's other namespaces follow it
}

export const ROLE_DEVELOPER = "catalyx-developer";
export const ROLE_ADMIN = "catalyx-admin";
export const ROLE_MODEL_HOST = "catalyx-model-host";

/** Catalyx roles (client roles of catalyx-api), for display. The API enforces them. */
export const ROLES = [
  { id: ROLE_DEVELOPER, label: "Developer", description: "The app: chat, approvals, workspaces, deployments" },
  { id: ROLE_ADMIN, label: "Admin", description: "Admin console; includes Developer" },
  { id: ROLE_MODEL_HOST, label: "Model host", description: "May host models" },
] as const;

export async function loadConfig(): Promise<RuntimeConfig> {
  const res = await fetch("/config.json", { cache: "no-store" });
  if (!res.ok) throw new Error(`config.json: HTTP ${res.status}`);
  return res.json();
}

export function createUserManager(cfg: RuntimeConfig): UserManager {
  const origin = window.location.origin;
  return new UserManager({
    authority: cfg.authority,
    client_id: cfg.clientId,
    redirect_uri: `${origin}/`,
    post_logout_redirect_uri: `${origin}/`,
    response_type: "code", // Authorization Code; oidc-client-ts always adds PKCE (S256)
    scope: "openid profile email",
    // Tokens live in memory only. Renewal uses the refresh token, no iframe.
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
    automaticSilentRenew: true,
  });
}

/** Start the sign-in, remembering the screen's address (#/…) so the callback returns to it. */
export function signIn(mgr: UserManager): Promise<void> {
  const here = window.location.hash;
  return mgr.signinRedirect(/^#\/[a-z/-]*$/.test(here) ? { state: here } : undefined);
}

/** Finish the redirect from Keycloak if the URL carries `code` and `state`. */
export async function completeSignIn(mgr: UserManager): Promise<User | null> {
  const params = new URLSearchParams(window.location.search);
  if (params.has("code") && params.has("state")) {
    const user = await mgr.signinRedirectCallback();
    // Back to the screen the sign-in started from (its #/… address, carried in the OIDC state).
    const back = typeof user.state === "string" && /^#\/[a-z/-]*$/.test(user.state) ? user.state : "";
    window.history.replaceState({}, document.title, `/${back}`);
    return user;
  }
  if (params.has("error")) {
    window.history.replaceState({}, document.title, "/");
    throw new Error(params.get("error_description") ?? params.get("error") ?? "sign-in failed");
  }
  return mgr.getUser();
}

/** Roles for display only. The API re-checks every role server-side. */
export function rolesFromToken(accessToken: string, roleClient: string): string[] {
  try {
    const payload = accessToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(payload));
    return claims?.resource_access?.[roleClient]?.roles ?? [];
  } catch {
    return [];
  }
}

/** Keycloak admin console of the catalyx realm, for Catalyx admins (group catalyx-admins). */
export function keycloakAdminUrl(cfg: RuntimeConfig): string {
  const base = cfg.authority.replace(/\/realms\/[^/]+\/?$/, "");
  // The catalyx realm's own admin console: Catalyx admins sign in with their Catalyx account.
  return `${base}/admin/catalyx/console/#/catalyx/users`;
}

/** Keycloak's account console for the signed-in user: password, sign-in sessions, two-factor. */
export function keycloakAccountUrl(cfg: RuntimeConfig): string {
  return `${cfg.authority.replace(/\/$/, "")}/account/`;
}
