// Approvals and Deploys. Preview: sample rows, and every action is disabled.
import { Fragment, useState, type ReactNode } from "react";
import { AlertIcon, ArrowRightIcon, BoxIcon, ChatIcon, ChevronIcon, GitBranchIcon, LayersIcon, MergeIcon, PlugIcon, ShieldIcon, WindowIcon } from "../icons";
import { rowToggle, PageHead, PreviewButton, PreviewNote, StateDot, StatePill, Tag } from "../ui";
import { APPROVAL, DEPLOYS, type DeployKind } from "./data";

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

      <div className="approvals-layout">
        <nav className="approval-queue" aria-label="Waiting for a decision" data-testid="approval-queue">
          <h2 className="queue-title">
            Waiting <span className="count">1</span>
          </h2>
          <button type="button" className="queue-item active" aria-current="true" data-testid="approval-queue-churn">
            <span className="queue-item-title">{APPROVAL.title}</span>
            <span className="queue-item-sub">{APPROVAL.requestedBy}, {APPROVAL.waiting}</span>
            <StateDot tone="busy">Awaiting approval</StateDot>
          </button>
          <p className="queue-empty">Decided changes move to the chat that asked for them.</p>
        </nav>

      <article className="approval">
        <header className="approval-top">
          <div className="min0">
            <h2>{APPROVAL.title}</h2>
          </div>
          <StatePill tone="busy">Awaiting approval</StatePill>
        </header>
        <p className="muted approval-text">{APPROVAL.text}</p>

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
                  <tr className={`row-click${expanded ? " expanded" : ""}`} onClick={rowToggle} data-testid={`deploy-row-${d.name}`}>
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
                        data-row-toggle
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
