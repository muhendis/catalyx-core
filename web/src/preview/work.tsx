// Approvals, Workspaces and Deploys. Preview: sample rows, and every action is disabled.
import { Fragment, useState, type ReactNode } from "react";
import { AlertIcon, ArrowRightIcon, BoxIcon, ChatIcon, ChevronIcon, GitBranchIcon, LayersIcon, MergeIcon, NotebookIcon, PlugIcon, ShieldIcon, WindowIcon } from "../icons";
import { Meter, PageHead, PreviewButton, PreviewNote, StateDot, StatePill, Tag } from "../ui";
import { APPROVAL, DEPLOYS, WORKSPACES, type DeployKind } from "./data";

export function Approvals({ canApprove, onChat }: { canApprove: boolean; onChat: () => void }) {
  return (
    <section className="stack" data-testid="approvals">
      <PageHead
        title="Approvals"
        text={
          canApprove
            ? "Prod changes wait here for a Catalyx admin. Whoever asked for a change cannot approve it."
            : "Your prod changes wait here until a Catalyx admin decides."
        }
      />
      <PreviewNote />

      <article className="approval">
        <div className="approval-top">
          <span className="muted small">Approval 1 of 1</span>
          <StatePill tone="busy">Awaiting approval</StatePill>
        </div>
        <h2>{APPROVAL.title}</h2>
        <p className="muted">{APPROVAL.text}</p>

        <div className="tiles">
          {APPROVAL.tiles.map(([v, l]) => (
            <div key={l} className="tile">
              <b>{v}</b>
              <span className="muted small">{l}</span>
            </div>
          ))}
        </div>

        <dl className="props approval-props">
          {APPROVAL.details.map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd>{k === "Commit" || k === "Repo" ? <code>{v}</code> : v}</dd>
            </Fragment>
          ))}
        </dl>

        {canApprove ? (
          <div className="decide">
            <label className="field">
              <span>Note</span>
              <textarea rows={2} disabled placeholder="Required when you reject: say why, so the developer can fix it." />
            </label>
            <div className="decide-actions">
              <PreviewButton primary>
                <MergeIcon width={15} height={15} /> Approve, merge and release
              </PreviewButton>
              <PreviewButton>Reject</PreviewButton>
            </div>
          </div>
        ) : (
          <div className="banner banner-idle">
            <ShieldIcon />
            <span>A Catalyx admin approves or rejects this change. You will see the decision in the chat.</span>
          </div>
        )}

        <div className="approval-links">
          <span className="muted small">
            <GitBranchIcon width={14} height={14} /> Pull request #42 in the Git server
          </span>
          <button className="link-btn" onClick={onChat}>
            <ChatIcon width={14} height={14} /> Open the chat that asked for it <ArrowRightIcon width={14} height={14} />
          </button>
        </div>
      </article>
    </section>
  );
}

export function Workspaces() {
  return (
    <section className="stack" data-testid="workspaces">
      <PageHead
        title="Workspaces"
        text="JupyterLab and VS Code with a GPU or CPUs, opened from chat. Idle ones can be suspended and keep their data."
        actions={
          <PreviewButton primary>
            <NotebookIcon width={15} height={15} /> New workspace
          </PreviewButton>
        }
      />
      <PreviewNote />
      <div className="banner banner-idle">
        <AlertIcon />
        <span className="min0">
          <b>rag-deneme has been idle for 6 hours</b> and holds an H200. Suspend it to free the GPU; its data stays.
        </span>
        <PreviewButton>Suspend</PreviewButton>
      </div>

      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Workspace</th>
              <th>Code</th>
              <th>Resources</th>
              <th>Status</th>
              <th>Last used</th>
              <th aria-label="Action" />
            </tr>
          </thead>
          <tbody>
            {WORKSPACES.map((w) => (
              <tr key={w.name}>
                <td>
                  <div className="cell-main">
                    <span className="kind-icon">{w.tool === "VS Code" ? <WindowIcon /> : <NotebookIcon />}</span>
                    <div className="min0">
                      <b>{w.name}</b>
                      <small>
                        {w.tool} · {w.project}
                      </small>
                    </div>
                  </div>
                </td>
                <td>
                  <code className="repo">{w.repo}</code>
                </td>
                <td>
                  <div className="res">
                    <span>{w.resources}</span>
                    {w.state === "Suspended" ? <span className="muted small">—</span> : <Meter value={w.use} warn={w.use === 0} />}
                  </div>
                </td>
                <td>
                  <StateDot tone={w.tone}>{w.state}</StateDot>
                </td>
                <td className="muted">{w.lastUsed}</td>
                <td className="cell-action">
                  <PreviewButton primary={w.action === "Open"}>{w.action}</PreviewButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const KINDS: (DeployKind | "All")[] = ["All", "Model", "App", "Agent", "MCP server"];
const PROTOCOLS = ["REST", "gRPC", "MCP", "A2A"];
const KIND_ICONS: Record<DeployKind, ReactNode> = {
  Model: <BoxIcon />,
  App: <WindowIcon />,
  Agent: <LayersIcon />,
  "MCP server": <PlugIcon />,
};

export function Deploys({ onApprovals }: { onApprovals: () => void }) {
  const [kind, setKind] = useState<DeployKind | "All">("All");
  const [protocol, setProtocol] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const rows = DEPLOYS.filter((d) => (kind === "All" || d.kind === kind) && (!protocol || d.protocols.includes(protocol)));
  const count = (k: DeployKind | "All") => DEPLOYS.filter((d) => k === "All" || d.kind === k).length;

  return (
    <section className="stack" data-testid="deploys">
      <PageHead
        title="Deploys"
        text="Models, apps, agents and MCP servers you shipped. Staging goes live on its own; prod waits for approval."
      />
      <PreviewNote />
      <button className="banner banner-busy" onClick={onApprovals}>
        <AlertIcon />
        <span className="min0">
          <b>churn-model v3 is waiting for approval</b> to go to prod.
        </span>
        <span className="banner-link">
          Open <ArrowRightIcon width={15} height={15} />
        </span>
      </button>

      <div className="filters">
        <div className="seg" role="group" aria-label="Type">
          {KINDS.map((k) => (
            <button key={k} className={kind === k ? "on" : ""} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === "All" ? "All" : `${k}s`} <span className="count">{count(k)}</span>
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Protocol">
          {PROTOCOLS.map((p) => (
            <button key={p} className={protocol === p ? "on" : ""} aria-pressed={protocol === p} onClick={() => setProtocol(protocol === p ? null : p)}>
              {p}
            </button>
          ))}
        </div>
      </div>

      <div className="tbl-wrap">
        <table className="tbl tbl-deploys">
          <thead>
            <tr>
              <th>Deploy</th>
              <th>Protocols</th>
              <th>Code</th>
              <th>Environment</th>
              <th>Status</th>
              <th aria-label="Details" />
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => {
              const expanded = open === d.name;
              return (
                <Fragment key={d.name}>
                  <tr className={expanded ? "expanded" : ""}>
                    <td>
                      <div className="cell-main">
                        <span className="kind-icon">{KIND_ICONS[d.kind]}</span>
                        <div className="min0">
                          <b>{d.name}</b>
                          <small>
                            {d.kind} · {d.when}
                          </small>
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="tags">
                        {d.protocols.map((p) => (
                          <Tag key={p}>{p}</Tag>
                        ))}
                      </span>
                    </td>
                    <td>
                      <code className="repo">{d.repo}</code>
                    </td>
                    <td>
                      <span className={`env env-${d.env.toLowerCase()}`}>{d.env}</span> <span className="muted">{d.version}</span>
                    </td>
                    <td>
                      <StateDot tone={d.tone}>{d.state}</StateDot>
                    </td>
                    <td className="cell-action">
                      <button
                        className="icon-btn"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? "Hide" : "Show"} details of ${d.name}`}
                        onClick={() => setOpen(expanded ? null : d.name)}
                      >
                        <ChevronIcon className={expanded ? "rot" : undefined} />
                      </button>
                    </td>
                  </tr>
                  {expanded && (
                    <tr className="detail">
                      <td colSpan={6}>
                        <div className="detail-grid">
                          <div>
                            <h4>Endpoints</h4>
                            <ul className="endpoints">
                              {d.endpoints.map(([p, url]) => (
                                <li key={url}>
                                  <Tag>{p}</Tag>
                                  <code>{url}</code>
                                </li>
                              ))}
                            </ul>
                          </div>
                          {d.tools && (
                            <div>
                              <h4>{d.toolsFrom ? `MCP tools it uses, from ${d.toolsFrom}` : "MCP tools"}</h4>
                              <ul className="tools">
                                {d.tools.map((t) => (
                                  <li key={t.name}>
                                    <code>{t.name}</code>
                                    <span className="muted small">{t.text}</span>
                                    <span className={`rw${t.write ? " write" : ""}`}>{t.write ? "Write" : "Read"}</span>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="muted tbl-empty">
                  No deploys match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
