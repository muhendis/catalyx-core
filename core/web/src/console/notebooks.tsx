// Console → Workspaces → Notebooks: every notebook on the platform, listed from Kubernetes. An admin
// stops one that holds resources, or deletes it; its owner's files stay in their volumes either way.
import { useEffect } from "react";
import type { User } from "oidc-client-ts";
import { sendApi, type WsNotebook } from "../api";
import { ListBar, ListFoot, NoMatches, SortTh, by, useList } from "../ui";
import { NOTEBOOK_FILTERS, NotebookStatus, ToolIcon, notebookRank, notebookSize, notebookWeight, personName, toolName, when } from "../workspaces";
import { LoadError, useLoad, useOutcome } from "./shared";

type Filter = "all" | "running" | "stopped" | "error";
type Sort = "name" | "workspace" | "owner" | "size" | "made" | "status";
const SORTS: Record<Sort, (a: WsNotebook, b: WsNotebook) => number> = {
  name: by.text((nb) => nb.name),
  workspace: by.text((nb) => nb.workspace),
  owner: by.text((nb) => nb.owner),
  size: by.desc(by.num(notebookWeight)),
  made: by.date((nb) => nb.createdAt),
  status: by.num(notebookRank),
};
/** What needs a look first (failed, on its way), then the largest: those hold the most resources. */
const ORDER = by.all<WsNotebook>(SORTS.status, SORTS.size, SORTS.name);

export function AllNotebooks({ user, onCount }: { user: User; onCount: (n: number) => void }) {
  const { data, error, load } = useLoad(user, "/api/v1/admin/notebooks", (b) => (b as { notebooks: WsNotebook[] }).notebooks);
  const rows = useList<WsNotebook, Filter, Sort>(data, {
    key: (nb) => `${nb.namespace}/${nb.name}`,
    text: (nb) => [nb.name, nb.workspace, nb.owner, toolName(nb.kind), nb.status, nb.message],
    filters: NOTEBOOK_FILTERS,
    order: ORDER,
    sorts: SORTS,
  });
  const o = useOutcome();
  useEffect(() => {
    if (data) onCount(data.length);
  }, [data]);

  const path = (nb: WsNotebook) => `/api/v1/admin/notebooks/${encodeURIComponent(nb.namespace)}/${encodeURIComponent(nb.name)}`;
  const stop = async (nb: WsNotebook) => {
    o.check(await sendApi("POST", `${path(nb)}/stop`, user.access_token), [200], `${nb.name} is stopping; its files stay.`);
    rows.keep(`${nb.namespace}/${nb.name}`);
    await load();
  };
  const remove = async (nb: WsNotebook) => {
    if (!window.confirm(`Delete the notebook ${nb.name} in ${nb.workspace}? Its owner's files stay in their volumes.`)) return;
    o.check(await sendApi("DELETE", path(nb), user.access_token), [204], `${nb.name} is deleted; its owner's files stay.`);
    await load();
  };

  return (
    <div className="stack" data-testid="wsa-notebooks">
      <ListBar list={rows} search="Find a notebook, workspace or owner" searchTestId="wsa-nb-search" filterLabel="Status" />
      {o.view}
      <LoadError error={error} />
      <div className="tbl-wrap tbl-scroll">
        <table className="tbl cw-tbl">
          <thead>
            <tr>
              <SortTh list={rows} by="name">Notebook</SortTh>
              <SortTh list={rows} by="workspace">Workspace</SortTh>
              <SortTh list={rows} by="owner">Owner</SortTh>
              <SortTh list={rows} by="size">Size</SortTh>
              <SortTh list={rows} by="made">Made</SortTh>
              <SortTh list={rows} by="status">Status</SortTh>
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
            <NoMatches list={rows} noun="notebooks" colSpan={7} />
            {rows.rows.map((nb) => (
              <tr key={`${nb.namespace}/${nb.name}`} data-testid={`wsa-nb-${nb.name}`}>
                <td className="cw-nb">
                  <div className="cell-main">
                    <span className="kind-icon">
                      <ToolIcon kind={nb.kind} />
                    </span>
                    <div className="min0">
                      <b className="clip" title={nb.name}>
                        {nb.name}
                      </b>
                      <small>{toolName(nb.kind)}</small>
                    </div>
                  </div>
                </td>
                <td className="nowrap">{nb.workspace}</td>
                <td className="nowrap" title={nb.owner ?? undefined}>
                  {personName(nb.owner)}
                </td>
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
      <ListFoot list={rows} noun="notebooks" />
    </div>
  );
}
