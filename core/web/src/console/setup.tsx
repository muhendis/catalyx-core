// Console → Workspaces → Images, Settings and Audit: the images notebooks may start from, the few
// settings of the workspaces, and the record of every change an admin or a lead made.
import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { User } from "oidc-client-ts";
import { callApi, errorText, sendApi, type WsAuditEntry, type WsImage, type WsSettings } from "../api";
import { PlusIcon } from "../icons";
import { Card, FormPanel, ListBar, ListFoot, NoMatches, StateDot, Toolbar, useList, type ListFilter } from "../ui";
import { ToolIcon, toolName, when } from "../workspaces";
import { LoadError, useLoad, useOutcome } from "./shared";

export function Images({ user }: { user: User }) {
  const { data, error, load } = useLoad(user, "/api/v1/admin/images", (b) => (b as { images: WsImage[] }).images);
  const empty = { key: "", name: "", kind: "jupyter" as WsImage["kind"], image: "", enabled: true, sort: 100 };
  const [form, setForm] = useState<WsImage | null>(null);
  const o = useOutcome();
  const known = !!form && !!data?.some((i) => i.key === form.key);

  const put = async (i: WsImage, text: string) => {
    const ok = o.check(await sendApi("PUT", `/api/v1/admin/images/${encodeURIComponent(i.key)}`, user.access_token, { name: i.name, kind: i.kind, image: i.image, enabled: i.enabled, sort: i.sort }), [200], text);
    await load();
    return ok;
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    if (await put({ ...form, key: form.key.trim(), image: form.image.trim() }, `Image ${form.key} saved; plans offer it once you tick it there.`)) setForm(null);
  };

  return (
    <div className="stack" data-testid="wsa-images">
      <Toolbar
        end={
          <button className="btn btn-primary btn-sm" type="button" aria-expanded={!!form} data-testid="image-new" onClick={() => setForm(form ? null : empty)}>
            <PlusIcon width={14} height={14} />
            Add image
          </button>
        }
      >
        <span className="cw-lead">The images a notebook may start from. A plan offers the ones ticked in it.</span>
      </Toolbar>
      {o.view}
      <LoadError error={error} />
      {form && (
        <FormPanel title={known ? `Image ${form.key}` : "Add an image"} text="Saving with the key of an image in the list changes that image." onClose={() => setForm(null)}>
          <form className="form-grid" onSubmit={save} data-testid="image-form">
            <label className="field">
              Key
              <input value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value.toLowerCase() })} pattern="[a-z][a-z0-9\-]{1,39}" required autoFocus placeholder="jupyter-tf" data-testid="image-key" />
            </label>
            <label className="field">
              Name
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required placeholder="JupyterLab TensorFlow" data-testid="image-name" />
            </label>
            <label className="field">
              Tool
              <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as WsImage["kind"] })} data-testid="image-kind">
                <option value="jupyter">JupyterLab</option>
                <option value="vscode">VS Code</option>
              </select>
            </label>
            <label className="field span-2">
              Image
              <input value={form.image} onChange={(e) => setForm({ ...form, image: e.target.value })} required placeholder="registry/name:tag or …@sha256:…" data-testid="image-ref" />
              <small>A digest (@sha256:…) never changes under you; a tag can.</small>
            </label>
            <label className="field">
              Order
              <input value={form.sort} inputMode="numeric" onChange={(e) => setForm({ ...form, sort: Number(e.target.value) || 0 })} data-testid="image-sort" />
            </label>
            <div className="form-actions span-all">
              <button className="btn btn-primary" type="submit" data-testid="image-save">
                Save image
              </button>
              <button className="btn btn-ghost" type="button" onClick={() => setForm(null)}>
                Cancel
              </button>
            </div>
          </form>
        </FormPanel>
      )}
      <div className="tbl-wrap">
        <table className="tbl cw-tbl">
          <thead>
            <tr>
              <th>Image</th>
              <th>Reference</th>
              <th>Offered</th>
              <th className="cell-action">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data?.map((i) => (
              <tr key={i.key} data-testid={`image-row-${i.key}`} className={form?.key === i.key ? "cw-row-on" : undefined}>
                <td>
                  <div className="cell-main">
                    <span className="kind-icon">
                      <ToolIcon kind={i.kind} />
                    </span>
                    <div className="min0">
                      <b>{i.name}</b>
                      <small>
                        {i.key} · {toolName(i.kind)}
                      </small>
                    </div>
                  </div>
                </td>
                <td>
                  <code className="repo">{i.image}</code>
                </td>
                <td>{i.enabled ? <StateDot tone="ok">On</StateDot> : <StateDot tone="idle">Off</StateDot>}</td>
                <td className="cell-action">
                  <div className="row-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => setForm(i)} data-testid={`image-edit-${i.key}`}>
                      Edit
                    </button>
                    <button className="btn btn-quiet btn-sm" onClick={() => put({ ...i, enabled: !i.enabled }, `${i.name} is ${i.enabled ? "off: no new notebooks with it" : "on"}.`)} data-testid={`image-toggle-${i.key}`}>
                      {i.enabled ? "Turn off" : "Turn on"}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function SettingsForm({ user }: { user: User }) {
  const { data, error } = useLoad(user, "/api/v1/admin/settings", (b) => b as WsSettings);
  const [form, setForm] = useState<WsSettings | null>(null);
  const o = useOutcome();
  useEffect(() => {
    if (data) setForm(data);
  }, [data]);
  if (!form) return <div data-testid="wsa-settings">{error ? <LoadError error={error} /> : <div className="placeholder">Loading…</div>}</div>;
  const ov = (k: keyof WsSettings["quotaOverhead"], v: string) => setForm({ ...form, quotaOverhead: { ...form.quotaOverhead, [k]: k === "volumes" ? Number(v) || 0 : v } });

  const save = async (e: FormEvent) => {
    e.preventDefault();
    o.check(await sendApi("PUT", "/api/v1/admin/settings", user.access_token, form), [200], "Settings saved. Storage classes apply to volumes made from now on.");
  };
  return (
    <div className="cw-settings" data-testid="wsa-settings">
      <form className="stack" onSubmit={save} data-testid="settings-form">
        <Card title="Deletions">
          <label className="cw-switch">
            <input type="checkbox" checked={form.fourEyes} onChange={(e) => setForm({ ...form, fourEyes: e.target.checked })} data-testid="settings-four-eyes" />
            <span className="min0">
              <b>Four eyes: a deletion needs two different admins</b>
              <small>The first approval only marks the request; the data goes when a second admin approves.</small>
            </span>
          </label>
        </Card>
        <Card title="Volumes">
          <div className="form-grid">
            <label className="field">
              Home volumes' StorageClass
              <input value={form.homeStorageClass} onChange={(e) => setForm({ ...form, homeStorageClass: e.target.value })} placeholder="the cluster's default" data-testid="settings-home-class" />
            </label>
            <label className="field">
              Team volumes' StorageClass
              <input value={form.sharedStorageClass} onChange={(e) => setForm({ ...form, sharedStorageClass: e.target.value })} placeholder="the cluster's default" data-testid="settings-shared-class" />
            </label>
            <label className="field">
              Team volumes' access
              <select value={form.sharedAccessMode} onChange={(e) => setForm({ ...form, sharedAccessMode: e.target.value as WsSettings["sharedAccessMode"] })} data-testid="settings-shared-mode">
                <option value="ReadWriteOnce">ReadWriteOnce: one node</option>
                <option value="ReadWriteMany">ReadWriteMany: any node (needs a storage that offers it)</option>
              </select>
              <small>With ReadWriteOnce, a team's notebooks share one node.</small>
            </label>
          </div>
          <p className="muted small">Storage classes apply to volumes made from now on.</p>
        </Card>
        <Card title="Room in each quota beyond the plan">
          <p className="muted small">For Kubeflow's own pods and small jobs in a workspace's namespace.</p>
          <div className="form-grid cw-form-4">
            <label className="field">
              CPU
              <input value={form.quotaOverhead.cpu} onChange={(e) => ov("cpu", e.target.value)} data-testid="settings-ov-cpu" />
            </label>
            <label className="field">
              Memory
              <input value={form.quotaOverhead.memory} onChange={(e) => ov("memory", e.target.value)} data-testid="settings-ov-memory" />
            </label>
            <label className="field">
              Storage
              <input value={form.quotaOverhead.storage} onChange={(e) => ov("storage", e.target.value)} data-testid="settings-ov-storage" />
            </label>
            <label className="field">
              Volumes
              <input value={form.quotaOverhead.volumes} inputMode="numeric" onChange={(e) => ov("volumes", e.target.value)} data-testid="settings-ov-volumes" />
            </label>
          </div>
        </Card>
        <div className="form-actions">
          <button className="btn btn-primary" type="submit" data-testid="settings-save">
            Save settings
          </button>
          {o.view}
        </div>
      </form>
    </div>
  );
}

/** The detail of an audit entry as short `key: value` text; objects inside stay JSON. */
function detailText(detail: unknown): string {
  if (detail === null || detail === undefined) return "";
  if (typeof detail !== "object" || Array.isArray(detail)) return JSON.stringify(detail);
  return Object.entries(detail as Record<string, unknown>)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join(" · ");
}

/** What an entry is about, from the first part of its action (`notebook.stop`): the filters of the log. */
type Area = "all" | "notebook" | "member" | "workspace" | "deletion" | "limits" | "setup";
const AREA: Record<string, Area> = { notebook: "notebook", member: "member", workspace: "workspace", deletion: "deletion", plan: "limits", exception: "limits", image: "setup", settings: "setup" };
const area = (a: WsAuditEntry): Area => AREA[a.action.split(".")[0]] ?? "setup";
const AREAS: ListFilter<WsAuditEntry, Area>[] = [
  { value: "all", label: "All", test: () => true },
  { value: "notebook", label: "Notebooks", test: (a) => area(a) === "notebook", hideEmpty: true },
  { value: "member", label: "Members", test: (a) => area(a) === "member", hideEmpty: true },
  { value: "workspace", label: "Workspaces", test: (a) => area(a) === "workspace", hideEmpty: true },
  { value: "deletion", label: "Deletions", test: (a) => area(a) === "deletion", hideEmpty: true },
  { value: "limits", label: "Plans and exceptions", test: (a) => area(a) === "limits", hideEmpty: true },
  { value: "setup", label: "Setup", test: (a) => area(a) === "setup", hideEmpty: true },
];

export function Audit({ user }: { user: User }) {
  const [entries, setEntries] = useState<WsAuditEntry[]>([]);
  const [more, setMore] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [who, setWho] = useState("");
  const page = useCallback(
    async (before?: number) => {
      setBusy(true);
      try {
        const r = await callApi(`/api/v1/admin/audit?limit=50${before ? `&before=${before}` : ""}`, user.access_token);
        if (r.status !== 200) return setError(errorText(r));
        const got = (r.body as { entries: WsAuditEntry[] }).entries;
        setEntries((e) => (before ? [...e, ...got] : got));
        setMore(got.length === 50);
      } finally {
        setBusy(false);
      }
    },
    [user],
  );
  useEffect(() => {
    page();
  }, [page]);
  // Who and what narrow the entries loaded so far; the API pages them by 50, so the list shows all it has.
  const people = Array.from(new Set(entries.map((a) => a.actor))).sort();
  const byWho = who && people.includes(who) ? entries.filter((a) => a.actor === who) : entries;
  const rows = useList<WsAuditEntry, Area, never>(byWho, {
    key: (a) => String(a.id),
    text: (a) => [a.actor, a.action, a.target, JSON.stringify(a.detail)],
    filters: AREAS,
    page: 0,
  });
  const narrowed = rows.narrowed || byWho !== entries;
  return (
    <div className="stack" data-testid="wsa-audit">
      <ListBar
        list={rows}
        search="Find in the entries loaded"
        searchTestId="audit-search"
        filterLabel="About"
        end={
          people.length >= 2 && entries.length >= 6 ? (
            <select className="select cw-who" value={who} onChange={(e) => setWho(e.target.value)} aria-label="By" data-testid="audit-who">
              <option value="">Everyone</option>
              {people.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          ) : undefined
        }
      />
      <LoadError error={error} />
      <div className="tbl-wrap tbl-scroll">
        <table className="tbl cw-tbl cw-audit">
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>What</th>
              <th>On</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {entries.length === 0 && (
              <tr>
                <td colSpan={5} className="tbl-empty muted">
                  Nothing yet.
                </td>
              </tr>
            )}
            {entries.length > 0 && byWho.length === 0 ? (
              <tr>
                <td colSpan={5} className="tbl-empty muted">
                  No entry by {who} among those loaded.
                </td>
              </tr>
            ) : (
              <NoMatches list={rows} noun="entries" colSpan={5} />
            )}
            {rows.rows.map((a) => (
              <tr key={a.id}>
                <td className="nowrap muted">{when(a.at)}</td>
                <td className="nowrap">{a.actor}</td>
                <td className="nowrap">
                  <code>{a.action}</code>
                </td>
                <td className="nowrap">
                  <b>{a.target}</b>
                </td>
                <td className="cw-audit-detail">
                  <span title={JSON.stringify(a.detail)}>{detailText(a.detail)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {entries.length > 0 && (
        <ListFoot list={rows} noun="entries">
          {/* ListFoot says how many match when a filter is on; this says how far back the log is loaded. */}
          {!rows.narrowed && (
            <span className="list-range" role="status">
              <b>{narrowed ? byWho.length : entries.length}</b> {narrowed ? `of ${entries.length} entries loaded` : `entries${more ? " loaded" : ""}, newest first`}
            </span>
          )}
          {more && (
            <button className="btn btn-ghost btn-sm" onClick={() => page(entries[entries.length - 1].id)} disabled={busy} data-testid="audit-more">
              Load 50 older
            </button>
          )}
          {more && narrowed && <span className="subtle">Search and filters look only in what is loaded.</span>}
        </ListFoot>
      )}
    </div>
  );
}
