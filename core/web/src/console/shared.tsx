// What the tabs of Console → Workspaces share: loading a list, the outcome of an action, a form that
// opens on demand, a search box and the limit fields of plans and exceptions.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { User } from "oidc-client-ts";
import { callApi, errorText, type ApiResult, type WsImage, type WsLimits, type WsLimitsPatch } from "../api";
import { AlertIcon, CheckIcon, CloseIcon } from "../icons";

/** GET `path` on mount and on load(); `pick` takes the part of the body wanted (the path names what is loaded). */
export function useLoad<T>(user: User, path: string, pick: (b: unknown) => T) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef(pick);
  picker.current = pick;
  const load = useCallback(async () => {
    const r = await callApi(path, user.access_token);
    if (r.status === 200) {
      setData(picker.current(r.body));
      setError(null);
    } else {
      setError(errorText(r));
    }
  }, [user, path]);
  useEffect(() => {
    load();
  }, [load]);
  return { data, error, load };
}

/** The outcome of an action: an error, or a short note. */
export function useOutcome() {
  const [out, setOut] = useState<{ ok: boolean; text: string } | null>(null);
  const check = (r: ApiResult, ok: number[], text: string) => {
    const good = ok.includes(r.status);
    setOut({ ok: good, text: good ? text : errorText(r) });
    return good;
  };
  const view = out && (
    <p className={`cw-outcome ${out.ok ? "cw-outcome-ok" : "cw-outcome-bad"}`} role={out.ok ? "status" : "alert"} data-testid={out.ok ? "wsa-note" : "wsa-error"}>
      {out.ok ? <CheckIcon width={14} height={14} /> : <AlertIcon width={14} height={14} />}
      <span className="min0">{out.text}</span>
    </p>
  );
  return { check, view, clear: () => setOut(null) };
}

/** A list could not be loaded. */
export function LoadError({ error }: { error: string | null }) {
  return error ? (
    <p className="cw-outcome cw-outcome-bad" role="alert">
      <AlertIcon width={14} height={14} />
      <span className="min0">{error}</span>
    </p>
  ) : null;
}

/** A form that opens on demand above its list: a framed panel with a title and a close button; Escape closes it. */
export function FormPanel(props: { title: string; text?: ReactNode; onClose: () => void; children: ReactNode; testId?: string }) {
  return (
    <section
      className="cw-panel"
      aria-label={props.title}
      data-testid={props.testId}
      onKeyDown={(e) => {
        if (e.key === "Escape") props.onClose();
      }}
    >
      <div className="cw-panel-head">
        <div className="min0">
          <h3>{props.title}</h3>
          {props.text && <p>{props.text}</p>}
        </div>
        <button type="button" className="icon-btn icon-btn-sm" aria-label={`Close: ${props.title}`} onClick={props.onClose}>
          <CloseIcon />
        </button>
      </div>
      <div className="cw-panel-body">{props.children}</div>
    </section>
  );
}

/** The filter box above a table. */
export function Search(props: { value: string; onChange: (v: string) => void; label: string; testId?: string }) {
  return (
    <input
      type="search"
      className="input cw-search"
      value={props.value}
      onChange={(e) => props.onChange(e.target.value)}
      placeholder={props.label}
      aria-label={props.label}
      data-testid={props.testId}
    />
  );
}

/** True when every word typed is in one of the texts. */
export function matches(query: string, ...texts: (string | null | undefined)[]): boolean {
  const hay = texts.filter(Boolean).join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

// ------------------------------------------------------------------ limits (plans and exceptions)

type Group = "notebook" | "person" | "team";
const GROUPS: [Group, string][] = [
  ["notebook", "A notebook"],
  ["person", "A person"],
  ["team", "The workspace in all"],
];
const FIELDS: { key: keyof WsLimits; label: string; short: string; kind: "count" | "cpu" | "size"; group: Group; hint?: string }[] = [
  { key: "cpuPerNotebook", label: "CPU a notebook", short: "CPU", kind: "cpu", group: "notebook", hint: "2 or 500m" },
  { key: "memoryPerNotebook", label: "Memory a notebook", short: "Memory", kind: "size", group: "notebook", hint: "8Gi" },
  { key: "gpuPerNotebook", label: "GPUs a notebook", short: "GPUs", kind: "count", group: "notebook" },
  { key: "notebooksPerPerson", label: "Notebooks a person", short: "Notebooks", kind: "count", group: "person" },
  { key: "runningPerPerson", label: "Running at once a person", short: "Running at once", kind: "count", group: "person" },
  { key: "homeSize", label: "Home volume a person", short: "Home volume", kind: "size", group: "person", hint: "grows, never shrinks" },
  { key: "totalCpu", label: "CPU in all", short: "CPU", kind: "cpu", group: "team" },
  { key: "totalMemory", label: "Memory in all", short: "Memory", kind: "size", group: "team" },
  { key: "totalGpu", label: "GPUs in all", short: "GPUs", kind: "count", group: "team" },
  { key: "totalNotebooks", label: "Notebooks in all", short: "Notebooks", kind: "count", group: "team" },
  { key: "sharedSize", label: "Team volume", short: "Team volume", kind: "size", group: "team", hint: "0 = none" },
];

/** The limit fields in three groups; with `partial`, an empty field means "as the plan". */
export function LimitFields(props: { value: WsLimitsPatch; onChange: (v: WsLimitsPatch) => void; images: WsImage[]; partial?: boolean; personOnly?: boolean; testId: string }) {
  const { value, onChange, partial } = props;
  const set = (k: keyof WsLimits, raw: string) => {
    const next = { ...value } as Record<string, unknown>;
    const f = FIELDS.find((x) => x.key === k);
    if (partial && raw.trim() === "") delete next[k];
    else next[k] = f?.kind === "count" ? Number(raw) : raw.trim();
    onChange(next as WsLimitsPatch);
  };
  const imgs = value.images;
  const toggle = (key: string) => {
    const cur = imgs ?? [];
    const next = cur.includes(key) ? cur.filter((i) => i !== key) : [...cur, key];
    onChange({ ...value, images: partial && next.length === 0 ? undefined : next });
  };
  return (
    <>
      {GROUPS.filter(([g]) => !(props.personOnly && g === "team")).map(([g, title]) => (
        <div className="cw-limits span-all" role="group" aria-label={title} key={g}>
          <h4>{title}</h4>
          <div className="cw-limits-grid">
            {FIELDS.filter((f) => f.group === g).map((f) => (
              <label className="field" key={f.key}>
                <span>
                  {f.short}
                  <span className="sr-only"> ({f.label})</span>
                </span>
                <input
                  data-testid={`${props.testId}-${f.key}`}
                  value={value[f.key] === undefined ? "" : String(value[f.key])}
                  onChange={(e) => set(f.key, e.target.value)}
                  inputMode={f.kind === "count" ? "numeric" : undefined}
                  placeholder={partial ? "as the plan" : undefined}
                  required={!partial}
                />
                {f.hint && <small>{f.hint}</small>}
              </label>
            ))}
          </div>
        </div>
      ))}
      <fieldset className="field span-all choices">
        <legend>Images{partial ? " (none ticked: as the plan)" : ""}</legend>
        <div className="choice-list">
          {props.images.map((i) => (
            <label key={i.key} className="choice">
              <input type="checkbox" checked={imgs?.includes(i.key) ?? false} onChange={() => toggle(i.key)} data-testid={`${props.testId}-image-${i.key}`} />
              {i.name}
              {!i.enabled && <small className="muted">(off)</small>}
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}

/** What an exception changes, one entry per limit: ["CPU a notebook", "16"]. */
export function limitsList(l: WsLimitsPatch): [string, string][] {
  const parts: [string, string][] = [];
  for (const f of FIELDS) if (l[f.key] !== undefined) parts.push([f.label, String(l[f.key])]);
  if (l.images) parts.push(["Images", l.images.join(", ")]);
  return parts;
}
