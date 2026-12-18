// Access tokens (D48): how programs call the services behind the gateway, with the standard OAuth2
// client credentials grant. Made, listed, given a new secret and revoked here; each is a Keycloak
// client whose JWTs the program gets from Keycloak itself.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { User } from "oidc-client-ts";
import { callApi, errorText, sendApi, type Credential, type GatewayService, type Issued, type TryClient } from "./api";
import { CheckIcon, CloseIcon, CopyIcon, KeyIcon, PlayIcon, PlusIcon, RefreshIcon } from "./icons";
import { EmptyState, PageHead, Segmented, StateDot, Tag, Toolbar, type Tone } from "./ui";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }) : "—");
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });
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
      {done ? <CheckIcon width={14} height={14} /> : <CopyIcon width={14} height={14} />}
      {done ? "Copied" : "Copy"}
    </button>
  );
}

const EMPTY = { name: "", description: "", services: [] as string[], days: "90", rpm: "600" };
/** Suggestions for an access token's requests a minute; any whole number up to MAX_RPM may be typed. */
const RPM = [60, 300, 600, 1200, 6000];
const MAX_RPM = 100_000;

const limit = (rpm: number) => (rpm > 0 ? `${rpm.toLocaleString()}/min` : "No limit");

/** A POSIX shell single-quoted string: safe for any text, quotes included. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The shell lines that get a JWT for a program's client into $TOKEN (needs curl and jq). */
export function tokenCommand(tokenUrl: string, clientId: string, secret: string, cacert: boolean): string {
  return [
    `TOKEN=$(curl -sS ${shellQuote(tokenUrl)}`,
    `  -d grant_type=client_credentials`,
    `  --data-urlencode client_id=${shellQuote(clientId)}`,
    `  --data-urlencode client_secret=${shellQuote(secret)}`,
    ...(cacert ? [`  --cacert catalyx-ca.crt`] : []),
    `  | jq -r .access_token)`,
  ].join(" \\\n");
}

/** One value to copy: its name, the value in full, and its copy button on one line. */
function SecretRow(props: { label: string; value: string; testId: string; strong?: boolean }) {
  return (
    <div className={`secret${props.strong ? " secret-strong" : ""}`}>
      <span className="secret-label">{props.label}</span>
      <code className="secret-value" data-testid={props.testId}>
        {props.value}
      </code>
      <CopyButton text={props.value} testId={`${props.testId}-copy`} />
    </div>
  );
}

type Filter = "all" | "active" | "ended";

export function AccessTokens(props: { user: User; isAdmin: boolean; onTry: (client: TryClient) => void }) {
  const { user, isAdmin } = props;
  const [list, setList] = useState<Credential[] | null>(null);
  const [services, setServices] = useState<GatewayService[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [making, setMaking] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [form, setForm] = useState(EMPTY);
  const [formError, setFormError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [created, setCreated] = useState<Issued | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // The private CA of this address, when the cluster serves one at /ca.crt (ingress.caSecret, D45).
  const [hasCa, setHasCa] = useState(false);
  useEffect(() => {
    fetch("/ca.crt", { method: "HEAD", cache: "no-store" })
      .then((r) => setHasCa(r.ok))
      .catch(() => setHasCa(false));
  }, []);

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
        setCreated(r.body as Issued);
        setForm(EMPTY);
        setMaking(false);
        setFilter("all");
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
  const renew = async (c: Credential) => {
    if (!window.confirm(`Make a new secret for ${c.name}? The current secret stops working at once.`)) return;
    setActionError(null);
    const r = await sendApi("POST", `/api/credentials/${encodeURIComponent(c.name)}/secret`, user.access_token);
    if (r.status === 200) setCreated(r.body as Issued);
    else setActionError(errorText(r));
    await load();
  };
  const remove = async (c: Credential) => {
    setActionError(null);
    const r = await sendApi("DELETE", `/api/credentials/${encodeURIComponent(c.name)}`, user.access_token);
    if (r.status !== 204) setActionError(errorText(r));
    await load();
  };

  const origin = window.location.origin;
  const example = created
    ? [
        tokenCommand(created.tokenUrl, created.clientId, created.clientSecret, hasCa),
        ...created.credential.services.map(
          (s) => `curl -H "Authorization: Bearer $TOKEN"${hasCa ? " --cacert catalyx-ca.crt" : ""} ${origin}/gateway/${s}/`,
        ),
      ].join("\n")
    : "";

  const active = list?.filter((c) => c.status === "active").length ?? 0;
  const shown = list?.filter((c) => filter === "all" || (filter === "active") === (c.status === "active")) ?? [];
  const columns = isAdmin ? 8 : 7;

  return (
    <section className="stack" data-testid="access-tokens">
      <PageHead
        title="Access tokens"
        text="An access token lets a program call the apps you choose through the API gateway, with standard OAuth2 client credentials."
        actions={
          <>
            <button className="btn btn-ghost btn-sm" onClick={load} disabled={busy}>
              <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
              Refresh
            </button>
            <button
              className={`btn ${created ? "btn-ghost" : "btn-primary"} btn-sm`}
              data-testid="token-new"
              aria-expanded={making}
              aria-controls="token-new-panel"
              onClick={() => setMaking(!making)}
            >
              <PlusIcon width={14} height={14} />
              New access token
            </button>
          </>
        }
      />

      {created && (
        <div className="issued" data-testid="access-token-created">
          <div className="issued-head">
            <span className="issued-icon">
              <KeyIcon />
            </span>
            <div className="min0">
              <h3>Copy {created.credential.name} now</h3>
              <p>
                This is the only time the secret is shown. Store it in your program's secret store. If it is lost, make a new
                secret; the old one then stops working.
              </p>
            </div>
          </div>
          <div className="issued-rows">
            <SecretRow label="Client ID" value={created.clientId} testId="access-token-client" />
            <SecretRow label="Client secret" value={created.clientSecret} testId="access-token-value" strong />
            <SecretRow label="Token URL" value={created.tokenUrl} testId="access-token-url" />
          </div>
          <details className="issued-how">
            <summary>Use it from a shell</summary>
            <div className="code-block">
              <div className="code-block-bar">
                <span>curl and jq</span>
                <CopyButton text={example} testId="access-token-example-copy" />
              </div>
              <pre>{example}</pre>
            </div>
          </details>
          <div className="issued-foot">
            <div className="form-actions">
              <button
                className="btn btn-primary"
                data-testid="access-token-try"
                onClick={() =>
                  props.onTry({ clientId: created.clientId, clientSecret: created.clientSecret, service: created.credential.services[0] })
                }
              >
                <PlayIcon width={14} height={14} />
                Try it in Playground
              </button>
              <button className="btn btn-ghost" data-testid="access-token-done" onClick={() => setCreated(null)}>
                I copied it
              </button>
            </div>
            <small className="muted">
              The program sends these to the token URL (grant type client_credentials), gets a token for 5 minutes and calls the
              gateway with it. OAuth2 libraries do this and the renewal for you.
              {hasCa && (
                <>
                  {" "}
                  This address uses a private certificate authority:{" "}
                  <a href="/ca.crt" download="catalyx-ca.crt" data-testid="access-token-ca">
                    download the CA certificate
                  </a>{" "}
                  for <code>--cacert catalyx-ca.crt</code>.
                </>
              )}
            </small>
          </div>
        </div>
      )}

      {making && (
        <div
          className="inline-panel"
          id="token-new-panel"
          onKeyDown={(e) => {
            if (e.key === "Escape") setMaking(false);
          }}
        >
          <div className="inline-panel-head">
            <h3>New access token</h3>
            <button type="button" className="icon-btn icon-btn-sm" aria-label="Close the new access token form" onClick={() => setMaking(false)}>
              <CloseIcon />
            </button>
          </div>
          <form className="form-grid" onSubmit={submit} data-testid="token-form">
            <label className="field">
              Name
              <input
                data-testid="token-name"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="reports-app"
                required
                autoComplete="off"
                autoFocus
              />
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
            <label className="field span-2">
              Requests per minute
              <input
                className="token-rpm"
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
              <small>0 to {MAX_RPM.toLocaleString()}; 0 = no limit of its own. Counted over all its apps; over it, the gateway answers 429. Each app's own limit still applies.</small>
            </label>
            <div className="form-actions span-all">
              <button className="btn btn-primary" type="submit" disabled={sending || form.services.length === 0} data-testid="token-submit">
                Create access token
              </button>
              <button className="btn btn-quiet" type="button" onClick={() => setMaking(false)}>
                Cancel
              </button>
              {form.services.length === 0 && !formError && <small className="muted">Choose at least one app.</small>}
              {formError && (
                <span className="error" role="alert" data-testid="token-error">
                  {formError}
                </span>
              )}
            </div>
          </form>
        </div>
      )}

      <section className="section">
        <Toolbar
          end={
            list && list.length > 0 ? (
              <Segmented<Filter>
                label="Status"
                value={filter}
                onChange={setFilter}
                options={[
                  { value: "all", label: "All", count: list.length, testId: "token-filter-all" },
                  { value: "active", label: "Active", count: active, testId: "token-filter-active" },
                  { value: "ended", label: "Ended", count: list.length - active, testId: "token-filter-ended" },
                ]}
              />
            ) : undefined
          }
        >
          <h2 className="section-title">{isAdmin ? "All access tokens" : "Your access tokens"}</h2>
        </Toolbar>
        {error && <p className="error">{error}</p>}
        {actionError && (
          <p className="error" role="alert" data-testid="token-action-error">
            {actionError}
          </p>
        )}
        {list && (
          <div className="tbl-wrap">
            <table className="tbl tbl-cards tbl-tokens">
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
                    <td colSpan={columns} className="tbl-empty">
                      <EmptyState
                        inline
                        title="No access tokens yet."
                        icon={<KeyIcon />}
                        actions={
                          making ? undefined : (
                            <button className="btn btn-ghost btn-sm" data-testid="token-empty-action" onClick={() => setMaking(true)}>
                              <PlusIcon width={14} height={14} />
                              Make the first one
                            </button>
                          )
                        }
                      >
                        Make one for each program that calls an app, so each can be limited and revoked on its own.
                      </EmptyState>
                    </td>
                  </tr>
                )}
                {list.length > 0 && shown.length === 0 && (
                  <tr>
                    <td colSpan={columns} className="tbl-empty muted">
                      No {filter === "active" ? "active" : "expired or revoked"} access tokens.
                    </td>
                  </tr>
                )}
                {shown.map((c) => (
                  <tr key={c.name} data-testid={`token-row-${c.name}`} className={c.status === "active" ? undefined : "row-ended"}>
                    <td className="c-name">
                      <div className="min0 token-name">
                        <b>{c.name}</b>
                        <span className="token-sub">
                          <small className="mono-name" data-testid={`token-client-${c.name}`}>
                            {c.clientId}
                          </small>
                          {c.description && <small className="token-what">{c.description}</small>}
                        </span>
                      </div>
                    </td>
                    <td className="c-meta" data-label="Apps">
                      <div className="tag-list">
                        {c.services.map((s) => (
                          <Tag key={s}>{s}</Tag>
                        ))}
                      </div>
                    </td>
                    <td className="c-meta num" data-label="Limit" data-testid={`token-limit-${c.name}`}>
                      {limit(c.requestsPerMinute)}
                    </td>
                    <td className="c-meta nowrap" data-label="Ends" title={c.expiresAt ? when(c.expiresAt) : undefined}>
                      {c.expiresAt ? day(c.expiresAt) : <span className="warn-text">Never</span>}
                    </td>
                    <td className="c-meta nowrap" data-label="Last used">
                      {c.lastUsedAt ? when(c.lastUsedAt) : <span className="subtle">Never used</span>}
                    </td>
                    <td className="c-status">
                      <span data-testid={`token-status-${c.name}`}>
                        <StateDot tone={TONE[c.status]}>{LABEL[c.status]}</StateDot>
                      </span>
                      {c.revokedReason && <small className="block">{c.revokedReason}</small>}
                    </td>
                    {isAdmin && (
                      <td className="c-meta nowrap" data-label="Owner">
                        {c.owner}
                      </td>
                    )}
                    <td className="c-actions cell-action">
                      <div className="row-actions">
                        {c.status === "active" ? (
                          <>
                            <button className="btn btn-ghost btn-sm" data-testid={`token-secret-${c.name}`} onClick={() => renew(c)}>
                              New secret
                            </button>
                            <button className="btn btn-quiet btn-sm danger" data-testid={`token-revoke-${c.name}`} onClick={() => revoke(c)}>
                              Revoke
                            </button>
                          </>
                        ) : (
                          <button className="btn btn-quiet btn-sm" data-testid={`token-delete-${c.name}`} onClick={() => remove(c)}>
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
        <p className="muted small table-note">
          The program gets a 5-minute token from Keycloak with its client ID and secret; the secret is shown once. A token works
          until its end date or until you revoke it, and stops on its own if you lose access to an app.
        </p>
      </section>
    </section>
  );
}
