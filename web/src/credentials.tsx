// Credentials (D43): machine callers of the services behind the gateway. Made, listed, given tokens
// and revoked here; the API keeps them in Keycloak and Keycloak issues the tokens.
import { Fragment, useCallback, useEffect, useState, type FormEvent } from "react";
import type { User } from "oidc-client-ts";
import {
  callApi,
  errorText,
  sendApi,
  type Credential,
  type GatewayService,
  type IssuedTokenInfo,
  type NewToken,
} from "./api";
import { CopyIcon, KeyIcon, PlusIcon, RefreshIcon } from "./icons";
import { Card, PageHead, StatePill, Tag, type Tone } from "./ui";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "—");

const CRED_TONE: Record<Credential["status"], Tone> = { active: "ok", expired: "idle", revoked: "bad" };
const TOKEN_TONE: Record<IssuedTokenInfo["status"], Tone> = { valid: "ok", expired: "idle", revoked: "bad" };

function CopyButton({ text, testId }: { text: string; testId?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-ghost btn-sm"
      data-testid={testId}
      onClick={async () => {
        await navigator.clipboard?.writeText(text).catch(() => undefined);
        setDone(true);
        window.setTimeout(() => setDone(false), 1500);
      }}
    >
      <CopyIcon width={14} height={14} />
      {done ? "Copied" : "Copy"}
    </button>
  );
}

/** A value to copy: a secret or a token, in a monospace box. */
function Secret({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="secret">
      <div className="secret-head">
        <small>{label}</small>
        <CopyButton text={value} testId={`${testId}-copy`} />
      </div>
      <code className="secret-value" data-testid={testId}>
        {value}
      </code>
    </div>
  );
}

function curlToken(tokenUrl: string, clientId: string, secret = "<secret>") {
  return `curl -s ${tokenUrl} \\\n  -d grant_type=client_credentials -d client_id=${clientId} -d client_secret=${secret}`;
}

function curlCall(service: string) {
  return `curl -H "Authorization: Bearer $TOKEN" ${window.location.origin}/gateway/${service}/`;
}

const EMPTY = { name: "", description: "", services: [] as string[], minutes: "5", days: "90" };

export function Credentials({ user, isAdmin }: { user: User; isAdmin: boolean }) {
  const [creds, setCreds] = useState<Credential[] | null>(null);
  const [tokenUrl, setTokenUrl] = useState("");
  const [services, setServices] = useState<GatewayService[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState(EMPTY);
  const [formError, setFormError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [created, setCreated] = useState<{ credential: Credential; secret: string } | null>(null);

  const [issued, setIssued] = useState<{ name: string; services: string[]; token: NewToken } | null>(null);
  const [rotated, setRotated] = useState<{ name: string; clientId: string; secret: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [tokens, setTokens] = useState<{ tokens: IssuedTokenInfo[]; refused: unknown[] } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [c, s] = await Promise.all([
        callApi("/api/credentials", user.access_token),
        callApi("/api/gateway/services", user.access_token),
      ]);
      if (c.status === 200) {
        const b = c.body as { credentials: Credential[]; tokenUrl: string };
        setCreds(b.credentials);
        setTokenUrl(b.tokenUrl);
        setError(null);
      } else {
        setError(errorText(c));
      }
      if (s.status === 200) {
        setServices((s.body as { services: GatewayService[] }).services.filter((x) => x.status === "approved"));
      }
    } finally {
      setBusy(false);
    }
  }, [user]);
  useEffect(() => {
    load();
  }, [load]);

  const loadTokens = useCallback(
    async (name: string) => {
      const r = await callApi(`/api/credentials/${encodeURIComponent(name)}/tokens`, user.access_token);
      if (r.status === 200) setTokens(r.body as { tokens: IssuedTokenInfo[]; refused: unknown[] });
      else setActionError(errorText(r));
    },
    [user],
  );

  const toggleService = (name: string) =>
    setForm((f) => ({
      ...f,
      services: f.services.includes(name) ? f.services.filter((s) => s !== name) : [...f.services, name],
    }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true);
    setFormError(null);
    try {
      const r = await sendApi("POST", "/api/credentials", user.access_token, {
        name: form.name.trim(),
        description: form.description.trim() || undefined,
        services: form.services,
        tokenMinutes: Number(form.minutes),
        validDays: Number(form.days),
      });
      if (r.status === 201) {
        const b = r.body as { credential: Credential; clientSecret: string };
        setCreated({ credential: b.credential, secret: b.clientSecret });
        setForm(EMPTY);
        await load();
      } else {
        setFormError(errorText(r));
      }
    } finally {
      setSending(false);
    }
  };

  /** Runs an action on a credential, then reloads the list (and its open token list). */
  const act = async (fn: () => Promise<void>) => {
    setActionError(null);
    await fn();
    await load();
    if (open) await loadTokens(open);
  };

  const getToken = (c: Credential) =>
    act(async () => {
      const r = await sendApi("POST", `/api/credentials/${encodeURIComponent(c.name)}/token`, user.access_token);
      if (r.status === 200) setIssued({ name: c.name, services: c.services, token: r.body as NewToken });
      else setActionError(errorText(r));
    });
  const rotate = (c: Credential) =>
    act(async () => {
      if (!window.confirm(`New secret for ${c.name}? The old one stops working now.`)) return;
      const r = await sendApi("POST", `/api/credentials/${encodeURIComponent(c.name)}/secret`, user.access_token);
      if (r.status === 200) setRotated({ name: c.name, clientId: c.clientId, secret: (r.body as { clientSecret: string }).clientSecret });
      else setActionError(errorText(r));
    });
  const revoke = (c: Credential) =>
    act(async () => {
      if (!window.confirm(`Revoke ${c.name}? It gets no new tokens and its tokens stop working within seconds.`)) return;
      const r = await sendApi("POST", `/api/credentials/${encodeURIComponent(c.name)}/revoke`, user.access_token);
      if (r.status !== 200) setActionError(errorText(r));
      if (issued?.name === c.name) setIssued(null);
    });
  const remove = (c: Credential) =>
    act(async () => {
      const r = await sendApi("DELETE", `/api/credentials/${encodeURIComponent(c.name)}`, user.access_token);
      if (r.status !== 204) setActionError(errorText(r));
      else if (open === c.name) setOpen(null);
    });
  const revokeToken = (c: Credential, t: IssuedTokenInfo) =>
    act(async () => {
      const path = `/api/credentials/${encodeURIComponent(c.name)}/tokens/${encodeURIComponent(t.tokenId)}/revoke`;
      const r = await sendApi("POST", path, user.access_token);
      if (r.status !== 204) setActionError(errorText(r));
    });
  const toggleTokens = async (name: string) => {
    if (open === name) {
      setOpen(null);
      return;
    }
    setOpen(name);
    setTokens(null);
    await loadTokens(name);
  };

  return (
    <section className="stack" data-testid="credentials">
      <PageHead
        title="Credentials"
        text="Credentials let programs call services behind the API gateway. Each has a client ID and a secret for Keycloak's client credentials grant, the services it may call, a token lifetime and an end date. Get tokens here or from the program, see every token issued, and revoke one token or the whole credential at once."
        actions={
          <button className="btn btn-ghost" onClick={load} disabled={busy}>
            <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
            Refresh
          </button>
        }
      />

      {created && (
        <Card title={`Save the secret of ${created.credential.name} now`} icon={<KeyIcon />}>
          <div className="stack" data-testid="credential-created">
            <p className="muted">The secret is shown only this once. Keep it in your program's secret store; get a new one with New secret if it is lost.</p>
            <Secret label="Client ID" value={created.credential.clientId} testId="credential-client-id" />
            <Secret label="Client secret" value={created.secret} testId="credential-secret" />
            <div>
              <small className="muted">Your program gets a token, then calls a service with it:</small>
              <pre className="snippet">{`${curlToken(tokenUrl, created.credential.clientId, created.secret)}\n\n${curlCall(created.credential.services[0] ?? "<service>")}`}</pre>
            </div>
            <div>
              <button className="btn btn-primary" data-testid="credential-created-done" onClick={() => setCreated(null)}>
                I saved it
              </button>
            </div>
          </div>
        </Card>
      )}

      {rotated && (
        <Card title={`New secret of ${rotated.name}`} icon={<KeyIcon />}>
          <div className="stack" data-testid="credential-rotated">
            <p className="muted">The old secret no longer works. Tokens already issued stay valid until they expire.</p>
            <Secret label="Client secret" value={rotated.secret} testId="credential-new-secret" />
            <div>
              <button className="btn btn-primary" onClick={() => setRotated(null)}>
                I saved it
              </button>
            </div>
          </div>
        </Card>
      )}

      {issued && (
        <Card title={`Token for ${issued.name}`} icon={<KeyIcon />}>
          <div className="stack" data-testid="issued-token-card">
            <p className="muted">
              Issued by Keycloak, valid until <b>{when(issued.token.expiresAt)}</b> ({Math.round(issued.token.expiresIn / 60)} min). Token ID{" "}
              <code>{issued.token.tokenId}</code>.
            </p>
            <Secret label="Access token" value={issued.token.accessToken} testId="issued-token" />
            <pre className="snippet">{`TOKEN=<the token>\n${issued.services.map(curlCall).join("\n")}`}</pre>
            <div>
              <button className="btn btn-ghost" onClick={() => setIssued(null)}>
                Close
              </button>
            </div>
          </div>
        </Card>
      )}

      <Card title="New credential" icon={<PlusIcon />}>
        <form className="form-grid" onSubmit={submit} data-testid="credential-form">
          <label className="field">
            Name
            <input
              data-testid="credential-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="reports-app"
              required
              autoComplete="off"
            />
            <small>Client ID: cred-{form.name.trim() || "<name>"}</small>
          </label>
          <label className="field span-2">
            Description
            <input
              data-testid="credential-description"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Nightly report job of team A"
            />
          </label>
          <fieldset className="field span-all choices" data-testid="credential-services">
            <legend>Services it may call</legend>
            {services.length === 0 && <small>No published services yet.</small>}
            <div className="choice-list">
              {services.map((s) => (
                <label key={s.name} className="choice">
                  <input
                    type="checkbox"
                    data-testid={`credential-service-${s.name}`}
                    checked={form.services.includes(s.name)}
                    onChange={() => toggleService(s.name)}
                  />
                  <span className="mono-name">{s.name}</span>
                </label>
              ))}
            </div>
            <small>Only services you may call yourself{isAdmin ? " (admins: any)" : ""}.</small>
          </fieldset>
          <label className="field">
            Token lifetime
            <select data-testid="credential-minutes" value={form.minutes} onChange={(e) => setForm({ ...form, minutes: e.target.value })}>
              {[5, 15, 30, 60].map((m) => (
                <option key={m} value={m}>
                  {m} minutes
                </option>
              ))}
            </select>
            <small>A token cannot be taken back by Keycloak once issued; keep it short.</small>
          </label>
          <label className="field">
            Valid for
            <select data-testid="credential-days" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })}>
              {[7, 30, 90, 180, 365].map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </select>
            <small>Then it gets no tokens and the gateway refuses its tokens.</small>
          </label>
          <div className="form-actions span-all">
            <button className="btn btn-primary" type="submit" disabled={sending || form.services.length === 0} data-testid="credential-submit">
              Create credential
            </button>
            {formError && (
              <span className="error" role="alert" data-testid="credential-error">
                {formError}
              </span>
            )}
          </div>
        </form>
      </Card>

      <h2 className="section-title">{isAdmin ? "All credentials" : "Your credentials"}</h2>
      {error && <p className="error">{error}</p>}
      {actionError && (
        <p className="error" role="alert" data-testid="credential-action-error">
          {actionError}
        </p>
      )}
      {creds && (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Credential</th>
                <th>Services</th>
                <th>Tokens last</th>
                <th>Ends</th>
                <th>Status</th>
                {isAdmin && <th>Owner</th>}
                <th className="cell-action">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {creds.length === 0 && (
                <tr>
                  <td colSpan={isAdmin ? 7 : 6} className="tbl-empty muted">
                    No credentials yet.
                  </td>
                </tr>
              )}
              {creds.map((c) => (
                <Fragment key={c.name}>
                  <tr data-testid={`credential-row-${c.name}`}>
                    <td>
                      <div className="min0">
                        <b className="mono-name">{c.clientId}</b>
                        <small className="block">{c.description || `created ${when(c.createdAt)}`}</small>
                      </div>
                    </td>
                    <td>
                      <div className="tag-list">
                        {c.services.map((s) => (
                          <Tag key={s}>{s}</Tag>
                        ))}
                      </div>
                    </td>
                    <td className="nowrap">{c.tokenMinutes} min</td>
                    <td className="nowrap">{when(c.revokedAt ?? c.expiresAt)}</td>
                    <td>
                      <span data-testid={`credential-status-${c.name}`}>
                        <StatePill tone={CRED_TONE[c.status]}>{c.status === "active" ? "Active" : c.status === "expired" ? "Expired" : "Revoked"}</StatePill>
                      </span>
                    </td>
                    {isAdmin && <td className="nowrap">{c.owner}</td>}
                    <td className="cell-action">
                      <div className="row-actions">
                        {c.status === "active" && (
                          <button className="btn btn-primary btn-sm" data-testid={`credential-get-token-${c.name}`} onClick={() => getToken(c)}>
                            Get token
                          </button>
                        )}
                        <button className="btn btn-ghost btn-sm" data-testid={`credential-tokens-${c.name}`} aria-expanded={open === c.name} onClick={() => toggleTokens(c.name)}>
                          Tokens
                        </button>
                        {c.status === "active" && (
                          <>
                            <button className="btn btn-ghost btn-sm" data-testid={`credential-rotate-${c.name}`} onClick={() => rotate(c)}>
                              New secret
                            </button>
                            <button className="btn btn-ghost btn-sm danger" data-testid={`credential-revoke-${c.name}`} onClick={() => revoke(c)}>
                              Revoke
                            </button>
                          </>
                        )}
                        {c.status !== "active" && (
                          <button className="btn btn-ghost btn-sm" data-testid={`credential-delete-${c.name}`} onClick={() => remove(c)}>
                            Delete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {open === c.name && (
                    <tr className="detail">
                      <td colSpan={isAdmin ? 7 : 6}>
                        <div data-testid={`token-list-${c.name}`} className="token-list">
                          {!tokens && <small className="muted">Loading tokens…</small>}
                          {tokens && tokens.tokens.length === 0 && <small className="muted">No tokens issued yet.</small>}
                          {tokens && tokens.tokens.length > 0 && (
                            <table className="tbl tbl-inner">
                              <thead>
                                <tr>
                                  <th>Token ID</th>
                                  <th>Issued</th>
                                  <th>Expires</th>
                                  <th>From</th>
                                  <th>Status</th>
                                  <th className="cell-action">
                                    <span className="sr-only">Actions</span>
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {tokens.tokens.map((t) => (
                                  <tr key={t.tokenId} data-testid={`token-row-${t.tokenId}`}>
                                    <td>
                                      <code title={t.tokenId}>{t.tokenId.replace(/^.*:/, "").slice(0, 8)}…</code>
                                    </td>
                                    <td className="nowrap">{when(t.issuedAt)}</td>
                                    <td className="nowrap">{when(t.expiresAt)}</td>
                                    <td className="nowrap">{t.ipAddress ?? "—"}</td>
                                    <td>
                                      <span data-testid={`token-status-${t.tokenId}`}>
                                        <StatePill tone={TOKEN_TONE[t.status]}>{t.status === "valid" ? "Valid" : t.status === "expired" ? "Expired" : "Revoked"}</StatePill>
                                      </span>
                                    </td>
                                    <td className="cell-action">
                                      {t.status === "valid" && (
                                        <button className="btn btn-ghost btn-sm danger" data-testid={`token-revoke-${t.tokenId}`} onClick={() => revokeToken(c, t)}>
                                          Revoke
                                        </button>
                                      )}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          )}
                          {tokens && tokens.refused.length > 0 && (
                            <small className="muted">{tokens.refused.length} refused token request(s), for example a wrong secret or a revoked credential.</small>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Card title="Using a credential" icon={<KeyIcon />}>
        <ol className="steps">
          <li>
            The program asks Keycloak for a token with its client ID and secret:
            <pre className="snippet">{curlToken(tokenUrl || "<token URL>", "cred-<name>")}</pre>
          </li>
          <li>It calls the service with the token until it expires, then asks for a new one.</li>
          <li>
            Revoke the credential, or a single token, when it should stop. The gateway refuses it within seconds; Keycloak issues it no new
            tokens.
          </li>
        </ol>
      </Card>
    </section>
  );
}
