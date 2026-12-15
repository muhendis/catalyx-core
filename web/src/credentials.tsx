// Access tokens (D43, D44): how programs call the services behind the gateway. Made, listed and
// revoked here; the API keeps them in Keycloak (only their hash) and swaps each for a short Keycloak
// JWT at the gateway.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { User } from "oidc-client-ts";
import { callApi, errorText, sendApi, type Credential, type GatewayService } from "./api";
import { CopyIcon, KeyIcon, PlayIcon, PlusIcon, RefreshIcon } from "./icons";
import { Card, PageHead, StatePill, Tag, type Tone } from "./ui";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "—");
const TONE: Record<Credential["status"], Tone> = { active: "ok", expired: "idle", revoked: "bad" };
const LABEL: Record<Credential["status"], string> = { active: "Active", expired: "Expired", revoked: "Revoked" };

export function CopyButton({ text, testId }: { text: string; testId?: string }) {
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

const EMPTY = { name: "", description: "", services: [] as string[], days: "90", rpm: "600" };
/** Suggestions for an access token's requests a minute; any whole number up to MAX_RPM may be typed. */
const RPM = [60, 300, 600, 1200, 6000];
const MAX_RPM = 100_000;

const limit = (rpm: number) => (rpm > 0 ? `${rpm.toLocaleString()}/min` : "No limit");

export function AccessTokens(props: { user: User; isAdmin: boolean; onTry: (token: string, service: string) => void }) {
  const { user, isAdmin } = props;
  const [list, setList] = useState<Credential[] | null>(null);
  const [services, setServices] = useState<GatewayService[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(EMPTY);
  const [formError, setFormError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [created, setCreated] = useState<{ credential: Credential; token: string } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [c, s] = await Promise.all([
        callApi("/api/credentials", user.access_token),
        callApi("/api/gateway/services", user.access_token),
      ]);
      if (c.status === 200) {
        setList((c.body as { credentials: Credential[] }).credentials);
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

  const toggle = (name: string) =>
    setForm((f) => ({ ...f, services: f.services.includes(name) ? f.services.filter((s) => s !== name) : [...f.services, name] }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true);
    setFormError(null);
    try {
      const r = await sendApi("POST", "/api/credentials", user.access_token, {
        name: form.name.trim(),
        description: form.description.trim() || undefined,
        services: form.services,
        validDays: Number(form.days),
        requestsPerMinute: Number(form.rpm),
      });
      if (r.status === 201) {
        const b = r.body as { credential: Credential; accessToken: string };
        setCreated({ credential: b.credential, token: b.accessToken });
        setForm(EMPTY);
        await load();
      } else {
        setFormError(errorText(r));
      }
    } finally {
      setSending(false);
    }
  };

  const revoke = async (c: Credential) => {
    if (!window.confirm(`Revoke ${c.name}? Calls with it are refused at once.`)) return;
    setActionError(null);
    const r = await sendApi("POST", `/api/credentials/${encodeURIComponent(c.name)}/revoke`, user.access_token);
    if (r.status !== 200) setActionError(errorText(r));
    if (created?.credential.name === c.name) setCreated(null);
    await load();
  };
  const remove = async (c: Credential) => {
    setActionError(null);
    const r = await sendApi("DELETE", `/api/credentials/${encodeURIComponent(c.name)}`, user.access_token);
    if (r.status !== 204) setActionError(errorText(r));
    await load();
  };

  const origin = window.location.origin;
  return (
    <section className="stack" data-testid="access-tokens">
      <PageHead
        title="Access tokens"
        text="An access token lets a program call the apps you choose through the API gateway. It is shown once, works until its end date or until you revoke it, and stops on its own if you lose access to an app."
        actions={
          <button className="btn btn-ghost" onClick={load} disabled={busy}>
            <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
            Refresh
          </button>
        }
      />

      {created && (
        <Card title={`Copy ${created.credential.name} now`} icon={<KeyIcon />}>
          <div className="stack" data-testid="access-token-created">
            <p className="muted">
              This is the only time the token is shown; Catalyx keeps only a fingerprint of it. Store it in your program's secret store. If it
              is lost, revoke it and make a new one.
            </p>
            <div className="secret">
              <div className="secret-head">
                <small>Access token</small>
                <CopyButton text={created.token} testId="access-token-copy" />
              </div>
              <code className="secret-value" data-testid="access-token-value">
                {created.token}
              </code>
            </div>
            <pre className="snippet">{created.credential.services.map((s) => `curl -H "Authorization: Bearer ${created.token}" ${origin}/gateway/${s}/`).join("\n")}</pre>
            <div className="form-actions">
              <button className="btn btn-primary" data-testid="access-token-try" onClick={() => props.onTry(created.token, created.credential.services[0])}>
                <PlayIcon width={14} height={14} />
                Try it in Playground
              </button>
              <button className="btn btn-ghost" data-testid="access-token-done" onClick={() => setCreated(null)}>
                I copied it
              </button>
            </div>
          </div>
        </Card>
      )}

      <Card title="New access token" icon={<PlusIcon />}>
        <form className="form-grid" onSubmit={submit} data-testid="token-form">
          <label className="field">
            Name
            <input data-testid="token-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="reports-app" required autoComplete="off" />
          </label>
          <label className="field span-2">
            What it is for
            <input
              data-testid="token-description"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Nightly report job of team A"
            />
          </label>
          <fieldset className="field span-all choices" data-testid="token-services">
            <legend>Apps it may call</legend>
            {services.length === 0 && <small>No published apps yet.</small>}
            <div className="choice-list">
              {services.map((s) => (
                <label key={s.name} className="choice">
                  <input type="checkbox" data-testid={`token-service-${s.name}`} checked={form.services.includes(s.name)} onChange={() => toggle(s.name)} />
                  <span className="mono-name">{s.name}</span>
                </label>
              ))}
            </div>
            <small>Only apps you may call yourself{isAdmin ? " (admins: any)" : ""}.</small>
          </fieldset>
          <label className="field">
            Ends
            <select data-testid="token-days" value={form.days} onChange={(e) => setForm({ ...form, days: e.target.value })}>
              {[7, 30, 90, 180, 365].map((d) => (
                <option key={d} value={d}>
                  in {d} days
                </option>
              ))}
              <option value="0">never (until revoked)</option>
            </select>
            {form.days === "0" && <small className="warn-text">Works until someone revokes it. Prefer an end date for programs that run unattended.</small>}
          </label>
          <label className="field">
            Requests per minute
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_RPM}
              step={1}
              required
              list="token-rpm-picks"
              data-testid="token-rpm"
              value={form.rpm}
              onChange={(e) => setForm({ ...form, rpm: e.target.value })}
            />
            <datalist id="token-rpm-picks">
              {RPM.map((r) => (
                <option key={r} value={r} />
              ))}
            </datalist>
            <small>0 to {MAX_RPM.toLocaleString()}; 0 = no limit of its own. Over it, the gateway answers 429 with Retry-After; each app's own limit still applies.</small>
          </label>
          <div className="form-actions span-all">
            <button className="btn btn-primary" type="submit" disabled={sending || form.services.length === 0} data-testid="token-submit">
              Create access token
            </button>
            {formError && (
              <span className="error" role="alert" data-testid="token-error">
                {formError}
              </span>
            )}
          </div>
        </form>
      </Card>

      <h2 className="section-title">{isAdmin ? "All access tokens" : "Your access tokens"}</h2>
      {error && <p className="error">{error}</p>}
      {actionError && (
        <p className="error" role="alert" data-testid="token-action-error">
          {actionError}
        </p>
      )}
      {list && (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Token</th>
                <th>Apps</th>
                <th>Limit</th>
                <th>Ends</th>
                <th>Last used</th>
                <th>Status</th>
                {isAdmin && <th>Owner</th>}
                <th className="cell-action">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.length === 0 && (
                <tr>
                  <td colSpan={isAdmin ? 8 : 7} className="tbl-empty muted">
                    No access tokens yet.
                  </td>
                </tr>
              )}
              {list.map((c) => (
                <tr key={c.name} data-testid={`token-row-${c.name}`}>
                  <td>
                    <div className="min0">
                      <b>{c.name}</b>
                      <small className="block mono-name">{c.tokenStart ? `${c.tokenStart}…` : ""}</small>
                      {c.description && <small className="block">{c.description}</small>}
                    </div>
                  </td>
                  <td>
                    <div className="tag-list">
                      {c.services.map((s) => (
                        <Tag key={s}>{s}</Tag>
                      ))}
                    </div>
                  </td>
                  <td className="nowrap" data-testid={`token-limit-${c.name}`}>
                    {limit(c.requestsPerMinute)}
                  </td>
                  <td className="nowrap">{c.expiresAt ? when(c.expiresAt) : <span className="warn-text">Never</span>}</td>
                  <td className="nowrap">{when(c.lastUsedAt)}</td>
                  <td>
                    <span data-testid={`token-status-${c.name}`}>
                      <StatePill tone={TONE[c.status]}>{LABEL[c.status]}</StatePill>
                    </span>
                    {c.revokedReason && <small className="block">{c.revokedReason}</small>}
                  </td>
                  {isAdmin && <td className="nowrap">{c.owner}</td>}
                  <td className="cell-action">
                    <div className="row-actions">
                      {c.status === "active" ? (
                        <button className="btn btn-ghost btn-sm danger" data-testid={`token-revoke-${c.name}`} onClick={() => revoke(c)}>
                          Revoke
                        </button>
                      ) : (
                        <button className="btn btn-ghost btn-sm" data-testid={`token-delete-${c.name}`} onClick={() => remove(c)}>
                          Delete
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
