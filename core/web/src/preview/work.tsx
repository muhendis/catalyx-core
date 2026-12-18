// Approvals and Deploys. Preview: sample rows, and every action is disabled.
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertIcon, ArrowRightIcon, BoxIcon, ChatIcon, CheckIcon, ChevronIcon, ClockIcon, GitBranchIcon, LayersIcon, MergeIcon, PlugIcon, ShieldIcon, WindowIcon } from "../icons";
import { rowToggle, PageHead, PreviewButton, PreviewNote, StateDot, StatePill, Tag } from "../ui";
import { Stages } from "./chat";
import { APPROVAL, APPROVALS_DECIDED, DEPLOYS, type DeployKind } from "./data";

export function Approvals({ canApprove, onChat }: { canApprove: boolean; onChat: () => void }) {
  return (
    <section className="stack" data-testid="approvals">
      <PageHead
        title="Approvals"
        text={canApprove ? "Prod changes from every team wait here for a Catalyx admin's decision." : "Your prod changes wait here until a Catalyx admin decides."}
      />
      <PreviewNote />

      <div className="approvals-layout">
        <nav className="approval-queue" aria-label="Waiting for a decision" data-testid="approval-queue">
          <h2 className="queue-title">
            Waiting <span className="count">1</span>
          </h2>
          <button type="button" className="queue-item active" aria-current="true" data-testid="approval-queue-churn">
            <span className="queue-item-title">{APPROVAL.title}</span>
            <span className="queue-item-sub">
              {APPROVAL.requestedBy}, {APPROVAL.waiting}
            </span>
          </button>
        </nav>

        <article className="approval" aria-labelledby="approval-title">
          <header className="approval-top">
            <div className="min0">
              <h2 id="approval-title">{APPROVAL.title}</h2>
              <Stages stages={APPROVAL.stages} />
            </div>
            <StatePill tone="busy">Awaiting approval</StatePill>
          </header>
          <p className="approval-text">{APPROVAL.text}</p>

          <section className="approval-block" aria-labelledby="approval-evidence">
            <h3 id="approval-evidence">
              What was checked <span className="muted">{APPROVAL.evidence.filter((e) => e.tone === "ok").length} of {APPROVAL.evidence.length} passed</span>
            </h3>
            <ul className="evidence" data-testid="approval-evidence">
              {APPROVAL.evidence.map((e) => (
                <li key={e.label} className={`evidence-${e.tone}`}>
                  {e.tone === "ok" ? <CheckIcon width={15} height={15} /> : <ClockIcon width={15} height={15} />}
                  <span className="evidence-label">{e.label}</span>
                  <b>{e.value}</b>
                  <span className="evidence-detail">{e.detail}</span>
                </li>
              ))}
            </ul>
          </section>

          <dl className="props approval-props">
            {APPROVAL.details.map(([k, v]) => (
              <Fragment key={k}>
                <dt>{k}</dt>
                <dd>{k === "Commit" || k === "Repo" ? <code>{v}</code> : v}</dd>
              </Fragment>
            ))}
          </dl>

          {canApprove ? (
            <Decide />
          ) : (
            <div className="banner banner-idle">
              <ShieldIcon />
              <span>A Catalyx admin approves or rejects this change. You will see the decision and its reason in the chat.</span>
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

        <section className="approvals-decided" aria-labelledby="approvals-decided-title" data-testid="approvals-decided">
          <h2 id="approvals-decided-title" className="queue-title">
            Decided recently
          </h2>
          <ul>
            {APPROVALS_DECIDED.map((d) => (
              <li key={d.title}>
                <span className="decided-title">{d.title}</span>
                <span className="decided-sub">
                  <StateDot tone={d.approved ? "ok" : "bad"}>{d.approved ? "Approved" : "Rejected"}</StateDot> by {d.by}, {d.when}
                </span>
                {d.reason && <q className="decided-reason">{d.reason}</q>}
              </li>
            ))}
          </ul>
          <p className="queue-empty">Each decision also goes to the chat that asked for it.</p>
        </section>
      </div>
    </section>
  );
}

/**
 * The admin's decision, in two steps so a prod change is never shipped by one stray click: pick Approve or
 * Reject, read what it does, then confirm. A rejection needs a reason (the developer reads it in the chat).
 * Esc or Cancel goes back, and focus returns to the button that opened the step.
 */
function Decide() {
  const [mode, setMode] = useState<"approve" | "reject" | null>(null);
  const [reason, setReason] = useState("");
  const [tried, setTried] = useState(false);
  const head = useRef<HTMLHeadingElement>(null);
  const opener = useRef<"approve" | "reject" | null>(null);
  const approveBtn = useRef<HTMLButtonElement>(null);
  const rejectBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (mode) head.current?.focus();
    else if (opener.current) (opener.current === "approve" ? approveBtn : rejectBtn).current?.focus();
  }, [mode]);

  const open = (m: "approve" | "reject") => {
    opener.current = m;
    setTried(false);
    setMode(m);
  };
  const close = () => setMode(null);
  const missing = tried && !reason.trim();

  if (!mode) {
    return (
      <div className="decide" data-testid="approval-decide">
        <p className="decide-who">
          <ShieldIcon width={15} height={15} /> You decide as a Catalyx admin. Whoever asked for a change cannot approve it.
        </p>
        <div className="decide-actions">
          <button ref={approveBtn} type="button" className="btn btn-primary btn-sm" onClick={() => open("approve")} data-testid="approval-approve">
            <CheckIcon width={15} height={15} /> Approve…
          </button>
          <button ref={rejectBtn} type="button" className="btn btn-ghost btn-sm" onClick={() => open("reject")} data-testid="approval-reject">
            Reject…
          </button>
        </div>
      </div>
    );
  }

  const approve = mode === "approve";
  return (
    <div
      className={`decide decide-step ${approve ? "decide-approve" : "decide-reject"}`}
      role="group"
      aria-labelledby="decide-title"
      data-testid={approve ? "approval-step-approve" : "approval-step-reject"}
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      <h3 id="decide-title" tabIndex={-1} ref={head}>
        {approve ? "Approve and ship to prod?" : "Reject this change?"}
      </h3>
      {approve ? (
        <ol className="decide-effects" aria-label="What approving does">
          {APPROVAL.onApprove.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ol>
      ) : (
        <p className="decide-effects-text">Nothing is merged or released. The developer reads your reason in the chat and can try again.</p>
      )}
      <label className="field">
        <span>{approve ? "Note (optional)" : "Reason"}</span>
        <textarea
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required={!approve}
          aria-invalid={!approve && missing ? true : undefined}
          aria-describedby={!approve && missing ? "reject-error" : undefined}
          placeholder={approve ? "For the change record" : "What should change before it can ship?"}
          data-testid="approval-reason"
        />
        {!approve && missing && (
          <span id="reject-error" className="error" role="alert" data-testid="approval-reason-error">
            Say why, so the developer knows what to fix.
          </span>
        )}
      </label>
      <div className="decide-actions">
        {approve ? (
          <PreviewButton primary testid="approval-confirm">
            <MergeIcon width={15} height={15} /> Approve, merge and release
          </PreviewButton>
        ) : (
          <PreviewButton
            danger
            testid="approval-confirm"
            guard={() => {
              setTried(true);
              return reason.trim() !== "";
            }}
          >
            Reject change
          </PreviewButton>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={close} data-testid="approval-cancel">
          Cancel
        </button>
      </div>
    </div>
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
