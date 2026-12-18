// Console → Platform overview: what waits for an admin first, then the systems' states in one row, the
// facts of this deployment, and how access is granted as a small reference.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { User } from "oidc-client-ts";
import { ROLES, keycloakAdminUrl, type RuntimeConfig } from "./auth";
import { callApi, errorText, type AdminStatus, type ApiResult, type SystemInfo, type SystemsStatus } from "./api";
import { useAwaitingDeletion } from "./console-workspaces";
import { AlertIcon, ArrowRightIcon, CheckIcon, ExternalIcon, LayersIcon, RefreshIcon, ShieldIcon } from "./icons";
import { SystemsSummary } from "./systems";
import { Card, KeyValue, PageHead, ResultView, Skeleton, Status, type Tone } from "./ui";

/** Where a row of the overview leads; App.tsx turns it into a change of screen. */
export type OverviewTarget = "deletions" | "systems";

/** Up to this many systems that are down get a row each in "Needs your attention". */
const DOWN_ROWS = 2;

interface Item {
  key: string;
  tone: Tone;
  title: string;
  text: ReactNode;
  target?: OverviewTarget;
  action?: string;
}

/** `onOpen`: opens Workspaces → Awaiting deletion or the Systems page; without it the rows only tell. */
export function AdminPanel({ user, cfg, onOpen }: { user: User; cfg: RuntimeConfig; onOpen?: (target: OverviewTarget) => void }) {
  const [result, setResult] = useState<ApiResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const awaiting = useAwaitingDeletion(user, true, tick);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setResult(await callApi("/api/admin/status", user.access_token));
    } finally {
      setBusy(false);
    }
  }, [user]);
  useEffect(() => {
    load();
  }, [load, tick]);

  // The systems that are down belong at the top too (the strip below shows all of them).
  const [down, setDown] = useState<SystemInfo[] | null>(null);
  useEffect(() => {
    let live = true;
    callApi("/api/systems", user.access_token)
      .then((r) => {
        const systems = r.status === 200 ? (r.body as Partial<SystemsStatus> | null)?.systems : null;
        if (live) setDown(Array.isArray(systems) ? systems.filter((s) => s.state === "down") : null);
      })
      .catch(() => {
        if (live) setDown(null);
      });
    return () => {
      live = false;
    };
  }, [user, tick]);

  const body = result?.status === 200 ? (result.body as AdminStatus) : null;
  const keys = body?.core.keycloak_jwks_keys ?? 0;
  const gateway = body?.gateway;

  // What needs a decision or a look, worst first.
  const items: Item[] = [];
  if (result && !body) items.push({ key: "status", tone: "bad", title: "The API did not answer with the status", text: errorText(result) });
  if (down) {
    // A few are a row each; many are one row that names them (the Systems page has the rest).
    if (down.length <= DOWN_ROWS) {
      for (const d of down) items.push({ key: `system-${d.id}`, tone: "bad", title: `${d.name} is down`, text: d.summary, target: "systems", action: "Systems" });
    } else {
      const first = down.slice(0, 5).map((d) => d.name).join(", ");
      items.push({ key: "systems-down", tone: "bad", title: `${down.length} systems are down`, text: down.length > 5 ? `${first} and ${down.length - 5} more` : first, target: "systems", action: "Systems" });
    }
  } else {
    // Without the systems' answer, what the status itself says about the core.
    if (body && body.core.api !== "ok") items.push({ key: "api", tone: "bad", title: "The core API is not healthy", text: body.core.api, target: "systems", action: "Systems" });
    if (body && body.core.keycloak_jwks !== "ok")
      items.push({ key: "keys", tone: "bad", title: "Keycloak's signing keys are not loaded", text: body.core.keycloak_jwks_error ?? body.core.keycloak_jwks, target: "systems", action: "Systems" });
    if (gateway && !gateway.loaded)
      items.push({ key: "gateway", tone: "bad", title: "The API gateway's services are not loaded", text: gateway.error ?? "Not loaded", target: "systems", action: "Systems" });
  }
  if (awaiting)
    items.push({
      key: "deletions",
      tone: "busy",
      title: `${awaiting} ${awaiting === 1 ? "deletion waits" : "deletions wait"} for your decision`,
      text: "Their volumes are kept until an admin decides.",
      target: "deletions",
      action: "Review",
    });
  if (gateway && gateway.waiting > 0)
    items.push({
      key: "services",
      tone: "busy",
      title: `${gateway.waiting} gateway ${gateway.waiting === 1 ? "service waits" : "services wait"} for approval`,
      text: "A waiting service has no route until an admin approves it.",
    });
  const loaded = result !== null;
  const bad = items.filter((i) => i.tone === "bad").length;

  return (
    <section className="stack" data-testid="admin-panel">
      <PageHead
        title="Platform overview"
        text={!loaded ? "What waits for you, and the state of this deployment." : bad > 0 ? "Something is down: see what needs your attention." : items.length > 0 ? "Everything checked is working. Something waits for you." : "All systems healthy. Nothing waits for you."}
        actions={
          <button className="btn btn-ghost btn-sm" onClick={() => setTick((t) => t + 1)} disabled={busy}>
            <RefreshIcon width={14} height={14} className={busy ? "spin" : undefined} />
            Refresh
          </button>
        }
      />

      <section className="ov-attention" aria-label="Needs your attention" data-testid="admin-attention">
        <h2 className="ov-attention-title">
          Needs your attention
          {items.length > 0 && <span className="ov-attention-count">{items.length}</span>}
        </h2>
        {!loaded ? (
          <div className="ov-item">
            <Skeleton width={220} />
          </div>
        ) : items.length === 0 ? (
          <div className="ov-item ov-item-ok">
            <span className="ov-item-mark">
              <CheckIcon />
            </span>
            <div className="min0">
              <b>Nothing waits for you</b>
              <p>No deletion to decide, no service to approve, and nothing that was checked is down.</p>
            </div>
          </div>
        ) : (
          items.map((i) => (
            <div key={i.key} className={`ov-item ov-item-${i.tone}`} data-testid={`admin-attention-${i.key}`}>
              <span className="ov-item-mark">
                <AlertIcon />
              </span>
              <div className="min0">
                <b>{i.title}</b>
                <p>{i.text}</p>
              </div>
              {i.target && onOpen && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpen(i.target!)}>
                  {i.action}
                  <ArrowRightIcon width={13} height={13} />
                </button>
              )}
            </div>
          ))
        )}
      </section>

      <SystemsSummary user={user} onOpen={onOpen ? () => onOpen("systems") : undefined} key={tick} />

      <div className="ov-grid">
        <Card title="This deployment" icon={<LayersIcon />} footer={result ? <ResultView testId="admin-result" result={result} collapsed /> : undefined}>
          {body ? (
            <KeyValue
              items={[
                { label: "Environment", value: body.environment, testId: "admin-environment" },
                { label: "Namespace", value: <code>{cfg.namespace}</code> },
                { label: "Version", value: body.version, testId: "admin-version" },
                { label: "Commit", value: <code className="ov-commit">{body.commit}</code>, testId: "admin-commit" },
                { label: "Core API", value: <Status value={body.core.api} /> },
                {
                  label: "Keycloak keys",
                  value: (
                    <span className="ov-health">
                      <Status value={body.core.keycloak_jwks} />
                      <span className="muted small">
                        {keys} signing {keys === 1 ? "key" : "keys"} loaded
                      </span>
                    </span>
                  ),
                },
                ...(gateway
                  ? [
                      {
                        label: "API gateway",
                        value: (
                          <span className="ov-health">
                            <Status value={gateway.loaded ? "ok" : (gateway.error ?? "Not loaded")} />
                            <span className="muted small">
                              {gateway.published} published, {gateway.waiting} waiting
                            </span>
                          </span>
                        ),
                      },
                    ]
                  : []),
              ]}
            />
          ) : (
            <div className="placeholder">{result ? "The API did not answer with the status." : "Loading…"}</div>
          )}
        </Card>

        <Card
          title="Access management"
          icon={<ShieldIcon />}
          actions={
            <a className="btn btn-ghost btn-sm" href={keycloakAdminUrl(cfg)} target="_blank" rel="noreferrer" data-testid="keycloak-admin-link">
              Open Keycloak
              <ExternalIcon width={13} height={13} />
            </a>
          }
        >
          <p className="muted small">
            Permissions are client roles of <code>catalyx-api</code> in Keycloak. Members of <code>catalyx-admins</code> grant them in the realm's admin console with their own Catalyx account.
          </p>
          <ul className="role-list">
            {ROLES.map((r) => (
              <li key={r.id}>
                <code>{r.id}</code>
                <span className="muted small">{r.description}</span>
              </li>
            ))}
          </ul>
          <details className="ov-howto">
            <summary>How to grant a role</summary>
            <ol className="steps">
              <li>
                <b>Users</b>, the user, <b>Role mapping</b>
              </li>
              <li>
                <b>Assign role</b>, filter by clients, <code>catalyx-api</code>
              </li>
              <li>Pick the role. It applies at the user's next token refresh, within 5 minutes</li>
            </ol>
          </details>
        </Card>
      </div>
    </section>
  );
}
