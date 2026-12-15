// Services behind the API gateway (D42): the admin console lists them and approves those published
// through the API. Publishing from the app comes with app deployment (D44).
import { useCallback, useEffect, useState } from "react";
import type { User } from "oidc-client-ts";
import { callApi, errorText, sendApi, type GatewayService } from "./api";
import { CheckIcon, RefreshIcon } from "./icons";
import { PageHead, StatePill } from "./ui";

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
