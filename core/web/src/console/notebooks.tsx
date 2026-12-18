// Console → Workspaces → Notebooks: every notebook on the platform, listed from Kubernetes. An admin
// stops one that holds resources, or deletes it; its owner's files stay in their volumes either way.
import { useEffect, useState } from "react";
import type { User } from "oidc-client-ts";
import { sendApi, type WsNotebook } from "../api";
import { Segmented, Toolbar } from "../ui";
import { NotebookStatus, ToolIcon, notebookSize, toolName, when } from "../workspaces";
import { LoadError, Search, matches, useLoad, useOutcome } from "./shared";

type Filter = "all" | "running" | "stopped" | "error";
const IN: Record<Filter, (nb: WsNotebook) => boolean> = {
  all: () => true,
  running: (nb) => nb.status === "running" || nb.status === "starting",
  stopped: (nb) => nb.status === "stopped" || nb.status === "stopping",
  error: (nb) => nb.status === "error",
};

export function AllNotebooks({ user, onCount }: { user: User; onCount: (n: number) => void }) {
  const { data, error, load } = useLoad(user, "/api/v1/admin/notebooks", (b) => (b as { notebooks: WsNotebook[] }).notebooks);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const o = useOutcome();
  useEffect(() => {
    if (data) onCount(data.length);
  }, [data]);

  const path = (nb: WsNotebook) => `/api/v1/admin/notebooks/${encodeURIComponent(nb.namespace)}/${encodeURIComponent(nb.name)}`;
  const stop = async (nb: WsNotebook) => {
    o.check(await sendApi("POST", `${path(nb)}/stop`, user.access_token), [200], `${nb.name} is stopping; its files stay.`);
    await load();
  };
  const remove = async (nb: WsNotebook) => {
    if (!window.confirm(`Delete the notebook ${nb.name} in ${nb.workspace}? Its owner's files stay in their volumes.`)) return;
    o.check(await sendApi("DELETE", path(nb), user.access_token), [204], `${nb.name} is deleted; its owner's files stay.`);
    await load();
  };

  const all = data ?? [];
  const n = (f: Filter) => all.filter(IN[f]).length;
  const shown = all.filter((nb) => IN[filter](nb) && matches(query, nb.name, nb.workspace, nb.owner, toolName(nb.kind)));

  return (
    <div className="stack" data-testid="wsa-notebooks">
      <Toolbar>
        <Search value={query} onChange={setQuery} label="Find a notebook, workspace or owner" testId="wsa-nb-search" />
        <Segmented
          label="Status"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All", count: all.length },
            { value: "running", label: "Running", count: n("running") },
            { value: "stopped", label: "Stopped", count: n("stopped") },
            { value: "error", label: "Error", count: n("error") },
          ]}
        />
      </Toolbar>
      {o.view}
      <LoadError error={error} />
      <div className="tbl-wrap">
        <table className="tbl cw-tbl">
          <thead>
            <tr>
              <th>Notebook</th>
              <th>Workspace</th>
              <th>Owner</th>
              <th>Size</th>
              <th>Made</th>
              <th>Status</th>
              <th className="cell-action">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data?.length === 0 && (
              <tr>
                <td colSpan={7} className="tbl-empty muted">
                  No notebooks.
                </td>
              </tr>
            )}
            {!!data?.length && shown.length === 0 && (
              <tr>
                <td colSpan={7} className="tbl-empty muted">
                  No notebook matches.
                </td>
              </tr>
            )}
            {shown.map((nb) => (
              <tr key={`${nb.namespace}/${nb.name}`} data-testid={`wsa-nb-${nb.name}`}>
                <td>
                  <div className="cell-main">
                    <span className="kind-icon">
                      <ToolIcon kind={nb.kind} />
                    </span>
                    <div className="min0">
                      <b>{nb.name}</b>
                      <small>{toolName(nb.kind)}</small>
                    </div>
                  </div>
                </td>
                <td className="nowrap">{nb.workspace}</td>
                <td className="nowrap">{nb.owner ?? "—"}</td>
                <td className="nowrap">{notebookSize(nb)}</td>
                <td className="nowrap muted">{when(nb.createdAt)}</td>
                <td>
                  <NotebookStatus nb={nb} />
                </td>
                <td className="cell-action">
                  <div className="row-actions">
                    {nb.status !== "stopped" && nb.status !== "stopping" && (
                      <button className="btn btn-ghost btn-sm" onClick={() => stop(nb)} data-testid={`wsa-nb-stop-${nb.name}`}>
                        Stop
                      </button>
                    )}
                    <button className="btn btn-quiet btn-sm danger" onClick={() => remove(nb)} data-testid={`wsa-nb-delete-${nb.name}`}>
                      Delete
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
