// Services behind the API gateway (D42): developers publish them, admins approve them.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { User } from "oidc-client-ts";
import { callApi, errorText, sendApi, type GatewayService } from "./api";
import { CheckIcon, PlusIcon, RefreshIcon, ShieldIcon } from "./icons";
import { Card, PageHead, StatePill } from "./ui";

/** Loads GET /api/gateway/services; reload() after every change. */
function useServices(user: User) {
  const [services, setServices] = useState<GatewayService[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(async () => {
    setBusy(true);
    try {
      const r = await callApi("/api/gateway/services", user.access_token);
      if (r.status === 200) {
        setServices((r.body as { services: GatewayService[] }).services);
        setError(null);
      } else {
        setError(errorText(r));
      }
    } finally {
      setBusy(false);
    }
  }, [user]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { services, error, busy, reload };
}

function RefreshButton({ busy, onClick }: { busy: boolean; onClick: () => void }) {
  return (
    <button className="btn btn-ghost" onClick={onClick} disabled={busy}>
      <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
      Refresh
    </button>
  );
}

function StatusPill({ s }: { s: GatewayService }) {
  return (
    <span data-testid={`service-status-${s.name}`}>
      {s.status === "approved" ? <StatePill tone="ok">Published</StatePill> : <StatePill tone="busy">Waiting for approval</StatePill>}
    </span>
  );
}

/** The services table, shared by the developer screen and the admin console. */
function ServiceTable(props: {
  services: GatewayService[];
  username: string;
  isAdmin: boolean;
  approving: boolean;
  onApprove?: (name: string) => void;
  onRemove: (name: string) => void;
}) {
  const { services, username, isAdmin } = props;
  return (
    <div className="tbl-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th>Service</th>
            <th>Address</th>
            <th>Limit</th>
            <th>Status</th>
            <th>Owner</th>
            <th className="cell-action">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {services.length === 0 && (
            <tr>
              <td colSpan={6} className="tbl-empty muted">
                No services yet.
              </td>
            </tr>
          )}
          {services.map((s) => {
            const mine = s.origin === "app" && s.owner === username;
            return (
              <tr key={s.name} data-testid={`service-row-${s.name}`}>
                <td>
                  <div className="min0">
                    <b className="mono-name">{s.name}</b>
                    <small className="block">{s.description || <span className="mono-name">{s.url}</span>}</small>
                  </div>
                </td>
                <td>
                  <code>{s.path}</code>
                </td>
                <td className="nowrap">{s.requestsPerMinute > 0 ? `${s.requestsPerMinute}/min` : "No limit"}</td>
                <td>
                  <StatusPill s={s} />
                </td>
                <td className="nowrap">{s.origin === "values" ? <small>values.yaml</small> : s.owner}</td>
                <td className="cell-action">
                  <div className="row-actions">
                    {props.onApprove && s.status === "pending" && (
                      <button
                        className="btn btn-primary btn-sm"
                        data-testid={`service-approve-${s.name}`}
                        disabled={props.approving}
                        onClick={() => props.onApprove?.(s.name)}
                      >
                        <CheckIcon width={14} height={14} />
                        Approve
                      </button>
                    )}
                    {s.origin === "app" && (mine || isAdmin) && (
                      <button
                        className="btn btn-ghost btn-sm"
                        data-testid={`service-remove-${s.name}`}
                        onClick={() => {
                          if (window.confirm(`Remove ${s.name}? Its address stops working and its role is deleted.`)) props.onRemove(s.name);
                        }}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const EMPTY = { name: "", url: "", description: "", limit: "600", timeout: "30" };

/** My work → APIs: publish a service and see every service behind the gateway. */
export function Apis({ user, username, isAdmin }: { user: User; username: string; isAdmin: boolean }) {
  const { services, error, busy, reload } = useServices(user);
  const [form, setForm] = useState(EMPTY);
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true);
    setFormError(null);
    setDone(null);
    try {
      const r = await sendApi("POST", "/api/gateway/services", user.access_token, {
        name: form.name.trim(),
        url: form.url.trim(),
        description: form.description.trim() || undefined,
        requestsPerMinute: Number(form.limit) || 0,
        timeoutSeconds: Number(form.timeout) || 30,
      });
      if (r.status === 201) {
        setDone(form.name.trim());
        setForm(EMPTY);
        await reload();
      } else {
        setFormError(errorText(r));
      }
    } finally {
      setSending(false);
    }
  };

  const remove = async (name: string) => {
    const r = await sendApi("DELETE", `/api/gateway/services/${encodeURIComponent(name)}`, user.access_token);
    if (r.status !== 204) setFormError(errorText(r));
    await reload();
  };

  const origin = window.location.origin;
  return (
    <section className="stack" data-testid="apis">
      <PageHead
        title="APIs"
        text="Publish a service from the cluster behind the API gateway. An admin approves it; then anyone holding its role can call it with a Keycloak token, within its rate limit."
        actions={<RefreshButton busy={busy} onClick={reload} />}
      />

      <Card title="Publish a service" icon={<PlusIcon />}>
        <form className="form-grid" onSubmit={submit} data-testid="publish-form">
          <label className="field">
            Name
            <input data-testid="publish-name" value={form.name} onChange={set("name")} placeholder="billing" required autoComplete="off" />
            <small>Its address: {origin}/gateway/{form.name.trim() || "<name>"}/</small>
          </label>
          <label className="field span-2">
            Service URL inside the cluster
            <input
              data-testid="publish-url"
              value={form.url}
              onChange={set("url")}
              placeholder="http://billing.team-a.svc.cluster.local:8080/"
              required
              autoComplete="off"
            />
            <small>Plain http to a Kubernetes Service; its path is the base path.</small>
          </label>
          <label className="field span-2">
            Description
            <input data-testid="publish-description" value={form.description} onChange={set("description")} placeholder="Invoices of team A" />
          </label>
          <label className="field">
            Requests per minute
            <input data-testid="publish-limit" type="number" min={0} max={100000} value={form.limit} onChange={set("limit")} />
            <small>0 = no limit</small>
          </label>
          <label className="field">
            Timeout (seconds)
            <input data-testid="publish-timeout" type="number" min={1} max={300} value={form.timeout} onChange={set("timeout")} />
          </label>
          <div className="form-actions span-all">
            <button className="btn btn-primary" type="submit" disabled={sending} data-testid="publish-submit">
              Ask to publish
            </button>
            {formError && (
              <span className="error" role="alert" data-testid="publish-error">
                {formError}
              </span>
            )}
            {done && (
              <span className="muted" role="status" data-testid="publish-done">
                {done} waits for an admin's approval. You hold its role; your next token carries it.
              </span>
            )}
          </div>
        </form>
      </Card>

      <h2 className="section-title">Services</h2>
      {error && <p className="error">{error}</p>}
      {services && <ServiceTable services={services} username={username} isAdmin={isAdmin} approving={false} onRemove={remove} />}

      <Card title="Calling a service" icon={<ShieldIcon />}>
        <ol className="steps">
          <li>
            The caller needs the service's role: <code>invoke</code> of the Keycloak client <code>svc-&lt;name&gt;</code>. Whoever asked to
            publish a service has it; a Catalyx admin grants it to others in <i>Users and roles</i>.
          </li>
          <li>
            A person signs in. A program uses a credential: make one in <i>My work → Credentials</i>, which also gives tokens and
            revokes them.
          </li>
          <li>
            Call the address with the token:
            <pre className="snippet">{`curl -H "Authorization: Bearer $TOKEN" ${origin}/gateway/<name>/`}</pre>
          </li>
        </ol>
      </Card>
    </section>
  );
}

/** Admin console → API gateway: approve and remove services. */
export function GatewayAdmin({ user, username }: { user: User; username: string }) {
  const { services, error, busy, reload } = useServices(user);
  const [approving, setApproving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const approve = async (name: string) => {
    setApproving(true);
    setActionError(null);
    try {
      const r = await sendApi("POST", `/api/gateway/services/${encodeURIComponent(name)}/approve`, user.access_token);
      if (r.status !== 200) setActionError(errorText(r));
      await reload();
    } finally {
      setApproving(false);
    }
  };
  const remove = async (name: string) => {
    setActionError(null);
    const r = await sendApi("DELETE", `/api/gateway/services/${encodeURIComponent(name)}`, user.access_token);
    if (r.status !== 204) setActionError(errorText(r));
    await reload();
  };

  const waiting = services?.filter((s) => s.status === "pending").length ?? 0;
  return (
    <section className="stack" data-testid="gateway-admin">
      <PageHead
        title="API gateway"
        text="Services behind the gateway at /gateway/<name>/. Approve a request after checking its URL: approving gives it a public address within seconds. Removing one deletes its address and its role."
        actions={<RefreshButton busy={busy} onClick={reload} />}
      />
      {services && (
        <p className="muted" data-testid="gateway-summary">
          {services.length - waiting} published, {waiting} waiting for approval.
        </p>
      )}
      {(error || actionError) && <p className="error">{actionError ?? error}</p>}
      {services && (
        <ServiceTable services={services} username={username} isAdmin approving={approving} onApprove={approve} onRemove={remove} />
      )}
    </section>
  );
}
