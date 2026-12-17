// Platform screens for Catalyx admins: the agents that run the platform, the software layer and the hardware
// layer. Preview: sample figures, not metrics from the cluster.
import { Fragment, useState, type ReactNode } from "react";
import { ActivityIcon, AlertIcon, BotIcon, ChartIcon, HexIcon, LayersIcon } from "../icons";
import { Meter, PageHead, PreviewButton, PreviewNote, StateDot, StatePill } from "../ui";
import { AGENTS, HARDWARE, LEVELS, SOFTWARE } from "./data";

export function PlatformAgents() {
  const [selected, setSelected] = useState("Ops agent");
  const agent = AGENTS.find((a) => a.name === selected) ?? AGENTS[0];

  return (
    <section className="stack" data-testid="platform-agents">
      <PageHead
        title="Platform agents"
        text="The agents that run Catalyx. Each starts in shadow mode and earns more autonomy, one action at a time."
      />
      <PreviewNote />
      <ul className="levels" aria-label="Autonomy levels">
        {LEVELS.map(([l, t]) => (
          <li key={l}>
            <span className={`lvl lvl-${l.toLowerCase()}`}>{l}</span>
            {t}
          </li>
        ))}
      </ul>

      <div className="split">
        <div className="tbl-wrap">
          <table className="tbl tbl-select">
            <thead>
              <tr>
                <th>Agent</th>
                <th>Level</th>
                <th>Status</th>
                <th>Last 24 h</th>
                <th>Accuracy</th>
              </tr>
            </thead>
            <tbody>
              {AGENTS.map((a) => (
                <tr
                  key={a.name}
                  className={a.name === agent.name ? "selected" : ""}
                  tabIndex={0}
                  aria-selected={a.name === agent.name}
                  onClick={() => setSelected(a.name)}
                  onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setSelected(a.name)}
                >
                  <td>
                    <div className="cell-main">
                      <span className="kind-icon">
                        <BotIcon />
                      </span>
                      <div className="min0">
                        <b>{a.name}</b>
                        <small>{a.text}</small>
                      </div>
                    </div>
                  </td>
                  <td>
                    <span className={`lvl lvl-${a.level.toLowerCase()}`}>{a.level}</span>
                  </td>
                  <td>
                    <StateDot tone={a.running ? "ok" : "idle"}>{a.running ? "Running" : "Shadow"}</StateDot>
                  </td>
                  <td className="muted">{a.last24}</td>
                  <td className="num">{a.accuracy}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <aside className="side-card" aria-label={agent.name}>
          <div className="side-head">
            <span className="kind-icon">
              <BotIcon />
            </span>
            <div className="min0">
              <b>{agent.name}</b>
              <small className="muted">{agent.text}</small>
            </div>
          </div>
          <div className="side-stats">
            <div>
              <b>{agent.accuracy}</b>
              <span className="muted small">Accuracy</span>
            </div>
            <div>
              <b>{agent.accepted ?? agent.last24}</b>
              <span className="muted small">{agent.accepted ? "Suggestions accepted" : "Last 24 h"}</span>
            </div>
          </div>
          {agent.actions && (
            <>
              <h4>Autonomy by action</h4>
              <ul className="side-list">
                {agent.actions.map(([a, why, l]) => (
                  <li key={a}>
                    <div className="min0">
                      <b>{a}</b>
                      <small className="muted">{why}</small>
                    </div>
                    <span className={`lvl lvl-${l.toLowerCase()}`}>{l}</span>
                  </li>
                ))}
              </ul>
              <PreviewButton primary>Promote suspending to L2</PreviewButton>
            </>
          )}
          <h4>Access</h4>
          <dl className="props">
            {agent.access.map(([k, v]) => (
              <Fragment key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </Fragment>
            ))}
          </dl>
        </aside>
      </div>
    </section>
  );
}

export function SoftwareLayer() {
  return (
    <section className="stack" data-testid="software-layer">
      <PageHead title="Software layer" text="Model serving, the platform services and the clusters they run on." />
      <PreviewNote />
      <div className="banner banner-busy">
        <AlertIcon />
        <span className="min0">{SOFTWARE.suggestion}</span>
        <PreviewButton>Send for approval</PreviewButton>
      </div>
      <Figures items={SOFTWARE.stats} />

      <h2 className="section-title">Model serving</h2>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Endpoint</th>
              <th>Compute</th>
              <th>p95 / target</th>
              <th>Throughput</th>
              <th>GPU</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {SOFTWARE.serving.map((s) => (
              <tr key={s.name}>
                <td>
                  <div className="min0">
                    <b>{s.name}</b>
                    <small className="muted block">{s.sub}</small>
                  </div>
                </td>
                <td>{s.compute}</td>
                <td>
                  <div className="res">
                    <span className="num">
                      {s.p95} / {s.slo} ms
                    </span>
                    <Meter value={Math.round((s.p95 / s.slo) * 100)} warn={s.p95 / s.slo > 0.85} />
                  </div>
                </td>
                <td className="num">{s.throughput}</td>
                <td className="num">{s.gpu}</td>
                <td>
                  <StateDot tone={s.tone}>{s.state}</StateDot>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 className="section-title">Platform services</h2>
      <div className="svc-grid">
        {SOFTWARE.services.map((g) => (
          <div key={g.group} className="svc-group">
            <h4>{g.group}</h4>
            <ul>
              {g.items.map(([name, what, figure, tone, state]) => (
                <li key={name}>
                  <div className="min0">
                    <b>{name}</b>
                    <small className="muted">{what}</small>
                  </div>
                  <span className="svc-figure muted small">{figure}</span>
                  <StateDot tone={tone}>{state}</StateDot>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      <h2 className="section-title">Clusters</h2>
      <div className="tiles tiles-4">
        {SOFTWARE.clusters.map(([name, role, note]) => (
          <div key={name} className="tile">
            <span className="kind-icon">
              <HexIcon />
            </span>
            <b>{name}</b>
            <span className="muted small">{role}</span>
            <span className="subtle small">{note}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function HardwareLayer() {
  return (
    <section className="stack" data-testid="hardware-layer">
      <PageHead title="Hardware layer" text="GPU nodes, storage and network across the clusters." />
      <PreviewNote />
      <div className="suggestions">
        {HARDWARE.suggestions.map((s) => (
          <div key={s.title} className={`banner banner-${s.tone}`}>
            <AlertIcon />
            <span className="min0">
              <b>{s.title}.</b> {s.text}
            </span>
            <PreviewButton>{s.action}</PreviewButton>
          </div>
        ))}
      </div>
      <Figures items={HARDWARE.stats} />

      <h2 className="section-title">GPU nodes</h2>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead>
            <tr>
              <th>Node</th>
              <th>Cluster</th>
              <th>GPUs</th>
              <th>GPU usage</th>
              <th>GPU memory</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {HARDWARE.nodes.map(([name, cluster, gpus, use, mem, tone, state]) => (
              <tr key={name}>
                <td>
                  <b className="mono-name">{name}</b>
                </td>
                <td className="muted">{cluster}</td>
                <td>{gpus}</td>
                <td>
                  <div className="res">
                    <span className="num">{use}%</span>
                    <Meter value={use} warn={tone === "bad"} />
                  </div>
                </td>
                <td>
                  <div className="res">
                    <span className="num">{mem}%</span>
                    <Meter value={mem} />
                  </div>
                </td>
                <td>
                  <StateDot tone={tone}>{state}</StateDot>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="grid-2">
        <Usage title="Storage" icon={<LayersIcon />} items={HARDWARE.storage} />
        <Usage title="Network" icon={<ActivityIcon />} items={HARDWARE.network} />
      </div>
    </section>
  );
}

function Figures({ items }: { items: string[][] }) {
  return (
    <div className="stats">
      {items.map(([label, value, hint]) => (
        <div key={label} className="stat">
          <div className="stat-head">
            <span className="stat-icon">
              <ChartIcon width={16} height={16} />
            </span>
            {label}
          </div>
          <div className="stat-value">
            <span className="stat-big">{value}</span>
          </div>
          <div className="muted small">{hint}</div>
        </div>
      ))}
    </div>
  );
}

function Usage({ title, icon, items }: { title: string; icon: ReactNode; items: [string, number][] }) {
  return (
    <div className="card">
      <div className="card-head">
        <div className="card-title">
          <span className="card-icon">{icon}</span>
          <h3>{title}</h3>
        </div>
        <StatePill tone="ok">Healthy</StatePill>
      </div>
      <div className="card-body">
        <ul className="usage">
          {items.map(([name, v]) => (
            <li key={name}>
              <span>{name}</span>
              <Meter value={v} warn={v > 80} />
              <span className="num">{v}%</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
