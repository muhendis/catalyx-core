// Sample answers of the Catalyx API for ui-local.spec.ts, in the real response shapes (core/web/src/api.ts,
// core/api/src). Every GET the screens make has an answer here; a path without one is reported by the walk,
// so a new endpoint is noticed. Nothing here is live data.

/** The moment the walk pretends it is (the browser's clock is fixed to it), so screenshots repeat. */
export const NOW = new Date("2026-12-18T09:30:00Z");
export const ORIGIN_ID = "https://id.local.test";
export const AUTHORITY = `${ORIGIN_ID}/realms/catalyx`;
export const NAMESPACE = "ai-platform-poc";
export const ENVIRONMENT = "catalyx.local.test";
const KUBEFLOW = "https://kubeflow.local.test";

export type RoleName = "developer" | "admin" | "both" | "norole";

/** Who signs in for each role; `roles` are the client roles of catalyx-api in the access token. */
export const PEOPLE: Record<RoleName, { sub: string; username: string; email: string; name: string; roles: string[] }> = {
  developer: { sub: "5f0c1a52-7d0e-4b7e-9a43-1f2d6c3b8e10", username: "elif.kaya", email: "elif.kaya@example.com", name: "Elif Kaya", roles: ["catalyx-developer"] },
  admin: { sub: "9b7d3e84-2c61-4f0a-8d15-6a4e0b9c7f21", username: "mert.aydin", email: "mert.aydin@example.com", name: "Mert Aydın", roles: ["catalyx-admin", "catalyx-developer"] },
  both: { sub: "c2a94f6b-51e8-4d37-b0c9-3e7f1a2d5b32", username: "zeynep.demir", email: "zeynep.demir@example.com", name: "Zeynep Demir", roles: ["catalyx-admin", "catalyx-developer", "catalyx-model-host"] },
  norole: { sub: "d41e8a07-93b2-4c56-a7f8-0b6c2d9e4a43", username: "can.yilmaz", email: "can.yilmaz@example.com", name: "Can Yılmaz", roles: [] },
};

const ago = (hours: number) => new Date(NOW.getTime() - hours * 3600_000).toISOString();
const ahead = (days: number) => new Date(NOW.getTime() + days * 86400_000).toISOString();

export interface Mocked {
  status: number;
  body?: unknown;
}

// ------------------------------------------------------------------ gateway and access tokens

const service = (name: string, o: Record<string, unknown>) => ({
  name,
  path: `/gateway/${name}/`,
  audience: `svc-${name}`,
  url: `http://${name}.${NAMESPACE}.svc:8080/`,
  requestsPerMinute: 600,
  timeoutSeconds: 30,
  status: "approved",
  origin: "app",
  description: null,
  owner: "elif.kaya",
  requestedAt: ago(24 * 20),
  approvedBy: "mert.aydin",
  approvedAt: ago(24 * 19),
  ...o,
});

const SERVICES = [
  service("hello", { origin: "values", audience: "hello", url: `http://catalyx-hello:8080/`, description: "Sample app: answers with a greeting", owner: null, requestedAt: null, approvedBy: null, approvedAt: null, requestsPerMinute: 120 }),
  service("churn-scoring", { description: "Churn probability for a subscriber", requestsPerMinute: 1200 }),
  service("doc-search", { description: "Search over the contract archive", owner: "zeynep.demir", timeoutSeconds: 60 }),
  service("invoice-ocr", { description: "Reads invoice PDFs into fields", status: "pending", owner: "can.yilmaz", requestedAt: ago(5), approvedBy: null, approvedAt: null }),
];

const credential = (name: string, o: Record<string, unknown>) => ({
  name,
  clientId: `cred-${name}`,
  description: null,
  services: ["hello"],
  owner: "elif.kaya",
  createdAt: ago(24 * 30),
  expiresAt: ahead(60),
  lastUsedAt: ago(1),
  revokedAt: null,
  revokedBy: null,
  revokedReason: null,
  requestsPerMinute: 600,
  status: "active",
  ...o,
});

const CREDENTIALS = [
  credential("reports-app", { description: "Nightly churn report", services: ["churn-scoring", "hello"], lastUsedAt: ago(0.2) }),
  credential("contract-bot", { description: "Teams bot of the legal team", services: ["doc-search"], requestsPerMinute: 60, createdAt: ago(24 * 7), expiresAt: ahead(83), lastUsedAt: ago(26) }),
  credential("load-test", { description: "Capacity test, November", services: ["hello"], requestsPerMinute: 6000, createdAt: ago(24 * 45), expiresAt: ago(24 * 15), lastUsedAt: ago(24 * 16), status: "expired" }),
  credential("old-dashboard", { description: "Replaced by reports-app", services: ["churn-scoring"], requestsPerMinute: 0, createdAt: ago(24 * 120), expiresAt: null, lastUsedAt: ago(24 * 40), revokedAt: ago(24 * 38), revokedBy: "mert.aydin", revokedReason: "The dashboard was retired", status: "revoked" }),
];

const issued = (name: string, o: Record<string, unknown> = {}) => ({
  credential: credential(name, { createdAt: NOW.toISOString(), expiresAt: ahead(90), lastUsedAt: null, ...o }),
  clientId: `cred-${name}`,
  clientSecret: "k3Vn8sQ2xLw7Rj4TzYb9Hc1Df6Gm0PaE",
  tokenUrl: `${AUTHORITY}/protocol/openid-connect/token`,
});

// ------------------------------------------------------------------ workspaces (D57)

const IMAGES = [
  { key: "jupyter-scipy", name: "JupyterLab SciPy", kind: "jupyter", image: "ghcr.io/kubeflow/kubeflow/notebook-servers/jupyter-scipy:v1.10.0", enabled: true, sort: 10 },
  { key: "jupyter-pytorch", name: "JupyterLab PyTorch (CUDA)", kind: "jupyter", image: "ghcr.io/kubeflow/kubeflow/notebook-servers/jupyter-pytorch-cuda-full:v1.10.0", enabled: true, sort: 20 },
  { key: "jupyter-tensorflow", name: "JupyterLab TensorFlow (CUDA)", kind: "jupyter", image: "ghcr.io/kubeflow/kubeflow/notebook-servers/jupyter-tensorflow-cuda-full:v1.10.0", enabled: false, sort: 30 },
  { key: "vscode-python", name: "VS Code Python", kind: "vscode", image: "ghcr.io/kubeflow/kubeflow/notebook-servers/codeserver-python:v1.10.0", enabled: true, sort: 40 },
];

const limits = (o: Record<string, unknown> = {}) => ({
  notebooksPerPerson: 5,
  runningPerPerson: 2,
  cpuPerNotebook: "4",
  memoryPerNotebook: "16Gi",
  gpuPerNotebook: 0,
  homeSize: "20Gi",
  sharedSize: "0",
  totalCpu: "8",
  totalMemory: "32Gi",
  totalGpu: 0,
  totalNotebooks: 5,
  images: ["jupyter-scipy", "vscode-python"],
  ...o,
});
const TEAM_LIMITS = limits({ sharedSize: "200Gi", totalCpu: "32", totalMemory: "128Gi", totalNotebooks: 12 });
const GPU_TEAM_LIMITS = limits({ cpuPerNotebook: "16", memoryPerNotebook: "64Gi", gpuPerNotebook: 2, homeSize: "50Gi", sharedSize: "500Gi", totalCpu: "64", totalMemory: "256Gi", totalGpu: 4, totalNotebooks: 12, images: ["jupyter-scipy", "jupyter-pytorch", "vscode-python"] });

const PLANS = [
  { id: 1, name: "Personal", kind: "personal", limits: limits(), updatedAt: ago(24 * 60) },
  { id: 2, name: "Personal GPU", kind: "personal", limits: limits({ cpuPerNotebook: "8", memoryPerNotebook: "32Gi", gpuPerNotebook: 1, totalCpu: "16", totalMemory: "64Gi", totalGpu: 1, images: ["jupyter-scipy", "jupyter-pytorch", "vscode-python"] }), updatedAt: ago(24 * 21) },
  { id: 3, name: "Team", kind: "team", limits: TEAM_LIMITS, updatedAt: ago(24 * 60) },
  { id: 4, name: "Team GPU", kind: "team", limits: GPU_TEAM_LIMITS, updatedAt: ago(24 * 9) },
];

const quota = (cpu: [string, string], mem: [string, string], gpu: [string, string], storage: [string, string], nbs: [string, string]) => ({
  hard: { "requests.cpu": cpu[1], "requests.memory": mem[1], "requests.nvidia.com/gpu": gpu[1], "requests.storage": storage[1], "count/notebooks.kubeflow.org": nbs[1] },
  used: { "requests.cpu": cpu[0], "requests.memory": mem[0], "requests.nvidia.com/gpu": gpu[0], "requests.storage": storage[0], "count/notebooks.kubeflow.org": nbs[0] },
});
const QUOTAS: Record<string, unknown> = {
  personal: quota(["2500m", "8"], ["10Gi", "32Gi"], ["0", "0"], ["20Gi", "25Gi"], ["3", "5"]),
  "fraud-ml": quota(["58", "64"], ["188Gi", "256Gi"], ["3", "4"], ["650Gi", "800Gi"], ["5", "12"]),
  "churn-analytics": quota(["6", "32"], ["24Gi", "128Gi"], ["0", "0"], ["240Gi", "320Gi"], ["2", "12"]),
  "contract-search": quota(["0", "32"], ["0", "128Gi"], ["0", "0"], ["0", "320Gi"], ["0", "12"]),
  "pricing-lab": quota(["0", "32"], ["0", "128Gi"], ["0", "0"], ["260Gi", "320Gi"], ["0", "12"]),
};

const member = (workspaceId: number, username: string, role: string, state = "active") => ({
  workspaceId,
  personSub: `sub-${username}`,
  username,
  email: `${username}@example.com`,
  role,
  homePvc: `home-${username.replace(/\./g, "-")}`,
  state,
});
const MEMBERS: Record<string, unknown[]> = {
  "fraud-ml": [member(2, "elif.kaya", "lead"), member(2, "zeynep.demir", "member"), member(2, "can.yilmaz", "member"), member(2, "ayse.celik", "viewer"), member(2, "burak.sahin", "member", "left")],
  "churn-analytics": [member(3, "zeynep.demir", "lead"), member(3, "elif.kaya", "viewer"), member(3, "emre.arslan", "member"), member(3, "selin.ozturk", "member", "offboarded")],
  "contract-search": [member(4, "can.yilmaz", "lead"), member(4, "elif.kaya", "member")],
  "pricing-lab": [member(5, "emre.arslan", "lead"), member(5, "ayse.celik", "member")],
};

const personalName = (username: string) => `u-${username.replace(/\./g, "-")}`;
const workspace = (name: string, o: Record<string, unknown>) => ({
  name,
  displayName: name,
  kind: "team",
  namespace: `${NAMESPACE}-ws-${name}`,
  role: "member",
  state: "ready",
  stateReason: null,
  plan: "Team",
  kubeflowUrl: `${KUBEFLOW}/?ns=${NAMESPACE}-ws-${name}`,
  ...o,
});

/** The caller's workspaces: a personal one and teams in every role and several states. */
function myWorkspaces(username: string, admin: boolean) {
  const mine = personalName(username);
  return [
    workspace(mine, { displayName: "Personal", kind: "personal", namespace: `${NAMESPACE}-${mine}`, role: "owner", plan: "Personal", kubeflowUrl: `${KUBEFLOW}/?ns=${NAMESPACE}-${mine}` }),
    workspace("fraud-ml", { displayName: "Fraud ML", role: admin ? "admin" : "lead", plan: "Team GPU" }),
    workspace("churn-analytics", { displayName: "Churn Analytics", role: "viewer" }),
    workspace("contract-search", { displayName: "Contract Search", role: "member", state: "creating" }),
  ];
}

const notebook = (ws: string, name: string, o: Record<string, unknown>) => {
  const namespace = ws.startsWith("u-") ? `${NAMESPACE}-${ws}` : `${NAMESPACE}-ws-${ws}`;
  return {
    name,
    namespace,
    ownerSub: "sub-elif.kaya",
    owner: "elif.kaya@example.com",
    kind: "jupyter",
    image: IMAGES[0].image,
    imageKey: "jupyter-scipy",
    cpu: "2",
    memory: "8Gi",
    gpu: 0,
    status: "running",
    message: null,
    url: `${KUBEFLOW}/notebook/${namespace}/${name}/`,
    createdAt: ago(24 * 3),
    volumes: ws.startsWith("u-") ? ["home-elif-kaya"] : ["home-elif-kaya", "team-shared"],
    ...o,
  };
};

function notebooksOf(ws: string, self: { username: string; email: string }): Record<string, unknown>[] {
  const me = { owner: self.email, ownerSub: `sub-${self.username}`, mine: true };
  const other = (username: string) => ({ owner: `${username}@example.com`, ownerSub: `sub-${username}`, mine: false });
  if (ws.startsWith("u-")) {
    return [
      notebook(ws, "analysis", { ...me, createdAt: ago(24 * 12) }),
      notebook(ws, "feature-store", { ...me, kind: "vscode", image: IMAGES[3].image, imageKey: "vscode-python", cpu: "500m", memory: "2Gi", status: "stopped", message: "Stopped by its owner", createdAt: ago(24 * 5) }),
      notebook(ws, "report-q4", { ...me, cpu: "1", memory: "4Gi", status: "starting", message: "Pulling the image", createdAt: ago(0.05) }),
    ];
  }
  if (ws === "fraud-ml") {
    return [
      notebook(ws, "train-xgb", { ...me, image: IMAGES[1].image, imageKey: "jupyter-pytorch", cpu: "16", memory: "64Gi", gpu: 2, createdAt: ago(24 * 2) }),
      notebook(ws, "graph-features", { ...other("zeynep.demir"), cpu: "8", memory: "32Gi", createdAt: ago(24 * 8) }),
      notebook(ws, "labeling", { ...other("can.yilmaz"), kind: "vscode", image: IMAGES[3].image, imageKey: "vscode-python", cpu: "2", memory: "8Gi", status: "stopped", createdAt: ago(24 * 15) }),
      notebook(ws, "embeddings-gpu", { ...other("zeynep.demir"), image: IMAGES[1].image, imageKey: "jupyter-pytorch", cpu: "16", memory: "64Gi", gpu: 1, status: "error", message: "0/6 nodes are available: 6 Insufficient nvidia.com/gpu", createdAt: ago(3) }),
      notebook(ws, "eda-archive", { ...other("burak.sahin"), cpu: "4", memory: "16Gi", status: "stopping", createdAt: ago(24 * 40) }),
    ];
  }
  if (ws === "churn-analytics") {
    return [
      notebook(ws, "weekly-refresh", { ...other("zeynep.demir"), cpu: "4", memory: "16Gi", createdAt: ago(24 * 30) }),
      notebook(ws, "survival-model", { ...other("emre.arslan"), cpu: "2", memory: "8Gi", status: "stopped", createdAt: ago(24 * 6) }),
    ];
  }
  return [];
}

const ADMIN_WORKSPACES = [
  workspace("fraud-ml", { displayName: "Fraud ML", role: "admin", plan: "Team GPU", owner: null, createdAt: ago(24 * 90), members: MEMBERS["fraud-ml"], quota: QUOTAS["fraud-ml"], awaitingDeletion: 1 }),
  workspace("churn-analytics", { displayName: "Churn Analytics", role: "admin", owner: null, createdAt: ago(24 * 70), members: MEMBERS["churn-analytics"], quota: QUOTAS["churn-analytics"], awaitingDeletion: 0 }),
  workspace("u-elif-kaya", { displayName: "elif.kaya", kind: "personal", namespace: `${NAMESPACE}-u-elif-kaya`, role: "admin", plan: "Personal", owner: "elif.kaya", createdAt: ago(24 * 95), members: [member(1, "elif.kaya", "owner")], quota: QUOTAS.personal, awaitingDeletion: 0 }),
  workspace("u-zeynep-demir", { displayName: "zeynep.demir", kind: "personal", namespace: `${NAMESPACE}-u-zeynep-demir`, role: "admin", plan: "Personal GPU", owner: "zeynep.demir", createdAt: ago(24 * 80), members: [member(6, "zeynep.demir", "owner")], quota: quota(["8", "16"], ["32Gi", "64Gi"], ["1", "1"], ["20Gi", "25Gi"], ["1", "5"]), awaitingDeletion: 0 }),
  workspace("contract-search", { displayName: "Contract Search", role: "admin", state: "creating", owner: null, createdAt: ago(0.1), members: MEMBERS["contract-search"], quota: null, awaitingDeletion: 0 }),
  workspace("pricing-lab", { displayName: "Pricing Lab", role: "admin", state: "archived", stateReason: "The project ended in November", owner: null, createdAt: ago(24 * 200), members: MEMBERS["pricing-lab"], quota: QUOTAS["pricing-lab"], awaitingDeletion: 1 }),
  workspace("u-selin-ozturk", { displayName: "selin.ozturk", kind: "personal", namespace: `${NAMESPACE}-u-selin-ozturk`, role: "admin", state: "failed", stateReason: "The home volume is not bound: no storage left in the class", plan: "Personal", owner: "selin.ozturk", createdAt: ago(24 * 2), members: [member(7, "selin.ozturk", "owner", "offboarded")], quota: null, awaitingDeletion: 0 }),
];

const deletion = (id: number, o: Record<string, unknown>) => ({
  id,
  kind: "workspace",
  workspace: "pricing-lab",
  namespace: `${NAMESPACE}-ws-pricing-lab`,
  personName: null,
  reason: "team-archived",
  note: null,
  requestedBy: "mert.aydin",
  requestedAt: ago(24 * 6),
  state: "pending",
  firstApprover: null,
  decidedBy: null,
  decidedAt: null,
  decisionReason: null,
  ...o,
});
const DELETIONS_OPEN = [
  deletion(41, { note: "The project ended in November", volumes: [{ name: "team-shared", size: "200Gi" }, { name: "home-emre-arslan", size: "20Gi" }, { name: "home-ayse-celik", size: "20Gi" }] }),
  deletion(43, { kind: "home", workspace: "fraud-ml", namespace: `${NAMESPACE}-ws-fraud-ml`, personName: "burak.sahin", reason: "left-team", requestedBy: "elif.kaya", requestedAt: ago(30), note: "Moved to the network team; his results are in the shared volume", volumes: [{ name: "home-burak-sahin", size: "50Gi" }] }),
  deletion(44, { kind: "home", workspace: "churn-analytics", namespace: `${NAMESPACE}-ws-churn-analytics`, personName: "selin.ozturk", reason: "user-disabled", requestedBy: "catalyx", requestedAt: ago(4), state: "approved", firstApprover: "zeynep.demir", volumes: [{ name: "home-selin-ozturk", size: "20Gi" }] }),
];
const DELETIONS_DONE = [
  deletion(38, { workspace: "demo-2025", namespace: `${NAMESPACE}-ws-demo-2025`, reason: "requested", requestedBy: "can.yilmaz", requestedAt: ago(24 * 20), note: "Demo for the board, no longer needed", state: "deleted", firstApprover: "zeynep.demir", decidedBy: "mert.aydin", decidedAt: ago(24 * 18), decisionReason: "Confirmed with the team lead" }),
  deletion(35, { kind: "home", workspace: "fraud-ml", namespace: `${NAMESPACE}-ws-fraud-ml`, personName: "ayse.celik", reason: "left-team", requestedBy: "elif.kaya", requestedAt: ago(24 * 33), state: "kept", decidedBy: "mert.aydin", decidedAt: ago(24 * 32), decisionReason: "She is back on the team in January" }),
  deletion(31, { kind: "home", workspace: "u-emre-arslan", namespace: `${NAMESPACE}-u-emre-arslan`, personName: "emre.arslan", reason: "user-disabled", requestedBy: "catalyx", requestedAt: ago(24 * 50), state: "cancelled", decidedBy: "catalyx", decidedAt: ago(24 * 49), decisionReason: "The account was enabled again" }),
];

const EXCEPTIONS = [
  { id: 7, workspaceId: 2, workspace: "fraud-ml", personSub: "sub-zeynep.demir", personName: "zeynep.demir", limits: { gpuPerNotebook: 4, memoryPerNotebook: "128Gi" }, reason: "Fine-tuning for the graph model, until the end of the quarter", setBy: "mert.aydin", until: ahead(13), createdAt: ago(24 * 10) },
  { id: 9, workspaceId: 3, workspace: "churn-analytics", personSub: null, personName: null, limits: { totalCpu: "48", totalNotebooks: 16 }, reason: "Year-end campaign scoring", setBy: "mert.aydin", until: ahead(30), createdAt: ago(24 * 2) },
  { id: 4, workspaceId: 1, workspace: "u-elif-kaya", personSub: null, personName: null, limits: { homeSize: "50Gi" }, reason: "Large parquet extracts from the data lake", setBy: "zeynep.demir", until: null, createdAt: ago(24 * 44) },
];

const SETTINGS = {
  fourEyes: true,
  homeStorageClass: "",
  sharedStorageClass: "ocs-storagecluster-cephfs",
  sharedAccessMode: "ReadWriteMany",
  quotaOverhead: { cpu: "500m", memory: "1Gi", storage: "5Gi", volumes: 2 },
};

const AUDIT_ROWS: [number, string, string, string, unknown][] = [
  [0.3, "mert.aydin", "exception.set", "churn-analytics", { totalCpu: "48", totalNotebooks: 16, until: "2027-01-17" }],
  [2, "elif.kaya", "notebook.create", "fraud-ml/train-xgb", { image: "jupyter-pytorch", cpu: "16", memory: "64Gi", gpu: 2 }],
  [4, "catalyx", "deletion.request", "churn-analytics", { kind: "home", person: "selin.ozturk", reason: "user-disabled" }],
  [4.2, "zeynep.demir", "deletion.approve", "churn-analytics", { id: 44, first: true }],
  [26, "elif.kaya", "member.remove", "fraud-ml", { person: "burak.sahin" }],
  [30, "elif.kaya", "deletion.request", "fraud-ml", { kind: "home", person: "burak.sahin" }],
  [50, "mert.aydin", "notebook.stop", "fraud-ml/eda-archive", { owner: "burak.sahin" }],
  [24 * 3, "zeynep.demir", "member.set", "churn-analytics", { person: "emre.arslan", role: "member" }],
  [24 * 6, "mert.aydin", "workspace.archive", "pricing-lab", { reason: "The project ended in November" }],
  [24 * 9, "mert.aydin", "plan.update", "Team GPU", { totalGpu: 4, gpuPerNotebook: 2 }],
  [24 * 12, "mert.aydin", "image.put", "jupyter-tensorflow", { enabled: false }],
  [24 * 18, "mert.aydin", "deletion.delete", "demo-2025", { id: 38, volumes: ["team-shared"], reason: "Confirmed with the team lead" }],
  [24 * 21, "zeynep.demir", "settings.update", "workspaces", { fourEyes: true }],
  [24 * 32, "mert.aydin", "deletion.keep", "fraud-ml", { id: 35, reason: "She is back on the team in January" }],
  [24 * 70, "mert.aydin", "workspace.create", "churn-analytics", { plan: "Team", lead: "zeynep.demir" }],
  [24 * 90, "mert.aydin", "workspace.create", "fraud-ml", { plan: "Team GPU", lead: "elif.kaya" }],
];
const AUDIT = AUDIT_ROWS.map(([hours, actor, action, target, detail], i) => ({ id: 500 - i, at: ago(hours), actor, action, target, detail }));

// ------------------------------------------------------------------ status and systems

const ADMIN_STATUS = {
  environment: ENVIRONMENT,
  version: "0.9.0",
  commit: "30f9c1c4e8a7b2d6f5013c9e7a4b8d2f6c1e0a95",
  core: { api: "ok", keycloak_jwks: "ok", keycloak_jwks_keys: 2, keycloak_jwks_error: null },
  gateway: { loaded: true, published: 3, waiting: 1, error: null },
};

/** GET /api/systems: the nine systems behind Catalyx, in mixed states. Details and links are for admins. */
function systems(admin: boolean) {
  // As core/api/src/systems.rs answers: the same ids, groups, order and wording of what each check proves.
  // LiteLLM is down here so that the down state and its Error detail are on the screenshots.
  const all: { id: string; name: string; group: string; purpose: string; state: string; summary: string; latency_ms: number | null; url: string | null; details: [string, string][] }[] = [
    { id: "api", name: "Catalyx API", group: "core", purpose: "Checks every token and role, and serves the app.", state: "ok", summary: "Answers", latency_ms: null, url: `https://${ENVIRONMENT}`, details: [["Version", "0.9.0"], ["Commit", "30f9c1c4e8a7"], ["Environment", ENVIRONMENT], ["Namespace", NAMESPACE]] },
    { id: "keycloak", name: "Keycloak", group: "core", purpose: "Sign-in, users, roles and access tokens.", state: "ok", summary: "2 signing keys loaded", latency_ms: null, url: `${ORIGIN_ID}/admin/catalyx/console/`, details: [["Realm", "catalyx"], ["Issuer", AUTHORITY], ["Checked", "the signing keys the API loaded"]] },
    { id: "gateway", name: "API gateway", group: "core", purpose: "Envoy in front of published services: token, audience and rate limit.", state: "ok", summary: "Answers, 3 services published", latency_ms: 5, url: null, details: [["Checked", `GET http://catalyx-gateway.${NAMESPACE}.svc:8080/gateway/`], ["Published", "3"], ["Waiting for approval", "1"]] },
    { id: "database", name: "PostgreSQL", group: "core", purpose: "Keycloak's data and Catalyx's own tables.", state: "ok", summary: "Answers", latency_ms: 2, url: null, details: [["Checked", "SELECT 1 on the database catalyx"], ["Host", "catalyx-postgres:5432"]] },
    { id: "kubernetes", name: "Kubernetes", group: "addon", purpose: "Runs every workload; holds the workspaces' runtime truth.", state: "ok", summary: "Answers the API's account", latency_ms: 18, url: null, details: [["Checked", "GET /apis/kubeflow.org/v1/notebooks?limit=1"], ["Version", "v1.31.6"]] },
    { id: "kubeflow", name: "Kubeflow", group: "addon", purpose: "Notebooks and pipelines for the workspaces.", state: "ok", summary: "Kubernetes serves its notebooks", latency_ms: 18, url: KUBEFLOW, details: [["Checked", "the Notebook kind through Kubernetes; not Kubeflow's own pods"], ["Notebooks", "9"]] },
    { id: "models", name: "Model serving", group: "addon", purpose: "KServe in the models namespace, reached only through LiteLLM.", state: "off", summary: "Not checked yet: the API may not read the models", latency_ms: null, url: null, details: [["Namespace", `${NAMESPACE}-models`]] },
    { id: "litellm", name: "LiteLLM", group: "addon", purpose: "The model gateway: one API and one key per team for every model.", state: "down", summary: "Does not answer", latency_ms: 2000, url: "https://litellm.local.test/ui/", details: [["Checked", `GET http://catalyx-litellm.${NAMESPACE}-litellm.svc:4000/health/liveliness`], ["Error", "no answer within 2 s"]] },
    { id: "observability", name: "Observability", group: "addon", purpose: "Prometheus, Loki and Grafana: metrics, logs and alerts.", state: "ok", summary: "Grafana answers", latency_ms: 9, url: "https://grafana.local.test", details: [["Checked", `GET http://catalyx-grafana.${NAMESPACE}-observability.svc:3000/api/health`], ["Stands for", "Prometheus and Loki answer only their own namespace"]] },
  ];
  return { checked_at: NOW.toISOString(), systems: admin ? all : all.map((s) => ({ ...s, url: null, details: [] })) };
}

// ------------------------------------------------------------------ the router

const FORBIDDEN: Mocked = { status: 403, body: { error: "forbidden", required_role: "catalyx-admin", source: "catalyx-api" } };

/**
 * The API's answer for one request, or null when the path is not mocked (the walk fails on those).
 * `path` is the URL path, `query` its search parameters.
 */
export function apiMock(method: string, path: string, query: URLSearchParams, role: RoleName, sent: unknown): Mocked | null {
  const who = PEOPLE[role];
  const admin = who.roles.includes("catalyx-admin");
  const seg = path.split("/").filter(Boolean).map(decodeURIComponent); // ["api", ...]
  const adminPath = path.startsWith("/api/admin/") || path.startsWith("/api/v1/admin/");
  if (adminPath && !admin) return FORBIDDEN;
  const body = (sent ?? {}) as Record<string, unknown>;

  if (method === "GET") {
    switch (path) {
      case "/api/core/status":
        return { status: 200, body: { status: "ok", time: NOW.toISOString(), subject: who.sub, username: who.username, roles: who.roles } };
      case "/api/models/status":
        return who.roles.includes("catalyx-model-host")
          ? { status: 200, body: { status: "ok", permission: "catalyx-model-host", username: who.username } }
          : { status: 403, body: { error: "forbidden", required_role: "catalyx-model-host", source: "catalyx-api" } };
      case "/api/admin/status":
        return { status: 200, body: ADMIN_STATUS };
      case "/api/systems":
        return { status: 200, body: systems(admin) };
      case "/api/gateway/services":
        return { status: 200, body: { services: SERVICES } };
      case "/api/credentials":
        return { status: 200, body: { credentials: CREDENTIALS } };
      case "/api/v1/workspaces":
        return { status: 200, body: { workspaces: myWorkspaces(who.username, admin), kubeflowUrl: KUBEFLOW } };
      case "/api/v1/images":
        return { status: 200, body: { images: IMAGES.filter((i) => i.enabled && (query.get("workspace") === "fraud-ml" || i.key !== "jupyter-pytorch")) } };
      case "/api/v1/admin/plans":
        return { status: 200, body: { plans: PLANS } };
      case "/api/v1/admin/images":
        return { status: 200, body: { images: IMAGES } };
      case "/api/v1/admin/exceptions":
        return { status: 200, body: { exceptions: EXCEPTIONS } };
      case "/api/v1/admin/settings":
        return { status: 200, body: SETTINGS };
      case "/api/v1/admin/workspaces":
        return { status: 200, body: { workspaces: ADMIN_WORKSPACES } };
      case "/api/v1/admin/notebooks":
        return {
          status: 200,
          body: {
            notebooks: ["u-elif-kaya", "fraud-ml", "churn-analytics"].flatMap((ws) =>
              notebooksOf(ws, PEOPLE.developer).map((n) => ({ ...n, mine: undefined, workspace: ws })),
            ),
          },
        };
      case "/api/v1/admin/deletions":
        return { status: 200, body: { deletions: query.get("all") === "true" ? [...DELETIONS_OPEN, ...DELETIONS_DONE] : DELETIONS_OPEN, fourEyes: SETTINGS.fourEyes } };
      case "/api/v1/admin/audit":
        return { status: 200, body: { entries: query.get("before") ? [] : AUDIT } };
    }
    // /api/v1/workspaces/<ws>[/notebooks|/limits|/members]
    if (seg[1] === "v1" && seg[2] === "workspaces" && seg[3]) {
      const ws = myWorkspaces(who.username, admin).find((w) => w.name === seg[3]);
      const name = seg[3];
      const team = !name.startsWith("u-");
      if (seg.length === 4 && ws) return { status: 200, body: ws };
      if (seg[4] === "notebooks" && seg.length === 5) return { status: 200, body: { notebooks: notebooksOf(name, who) } };
      if (seg[4] === "members" && seg.length === 5) return { status: 200, body: { members: MEMBERS[name] ?? [] } };
      if (seg[4] === "limits" && seg.length === 5) {
        const mine = notebooksOf(name, who).filter((n) => n.mine);
        return {
          status: 200,
          body: {
            limits: name === "fraud-ml" ? GPU_TEAM_LIMITS : team ? TEAM_LIMITS : limits(),
            mine: { notebooks: mine.length, running: mine.filter((n) => n.status === "running" || n.status === "starting").length },
            quota: team ? (QUOTAS[name] ?? null) : QUOTAS.personal,
          },
        };
      }
    }
    return null;
  }

  // Changes: a plausible success in the shape and status the screens expect; nothing is stored.
  const last = seg[seg.length - 1];
  if (method === "DELETE") return { status: 204 };
  if (path === "/api/credentials" && method === "POST") {
    return { status: 201, body: issued(String(body.name ?? "new-token"), { description: body.description ?? null, services: body.services ?? ["hello"], requestsPerMinute: body.requestsPerMinute ?? 600 }) };
  }
  if (seg[1] === "credentials" && last === "secret") return { status: 200, body: issued(seg[2]) };
  if (seg[1] === "credentials" && last === "revoke") return { status: 200, body: credential(seg[2], { status: "revoked", revokedAt: NOW.toISOString(), revokedBy: who.username }) };
  if (path === "/api/gateway/services" && method === "POST") return { status: 201, body: service(String(body.name ?? "new-service"), { status: "pending", approvedBy: null, approvedAt: null }) };
  if (seg[1] === "gateway" && last === "approve") return { status: 200, body: service(seg[3], {}) };
  if (seg[1] === "v1" && seg[2] === "workspaces" && seg[4] === "notebooks" && method === "POST") {
    if (seg.length === 5) return { status: 201, body: notebook(seg[3], String(body.name ?? "new-notebook"), { status: "starting", createdAt: NOW.toISOString() }) };
    return { status: 200, body: { name: seg[5], status: last === "stop" ? "stopping" : "starting" } };
  }
  if (seg[1] === "v1" && seg[2] === "workspaces" && seg[4] === "deletion-requests") return { status: 201, body: { id: 45, state: "pending" } };
  if (seg[1] === "v1" && seg[2] === "workspaces" && seg[4] === "members" && method === "PUT") return { status: 200, body: member(2, seg[5], String(body.role ?? "member")) };
  if (seg[1] === "v1" && seg[2] === "admin") {
    if (seg[3] === "deletions" && last === "delete") return { status: 200, body: { note: "Approved. With four eyes on, a second admin has to approve too." } };
    if (seg[3] === "deletions" && last === "keep") return { status: 200, body: { state: "kept" } };
    if (seg[3] === "workspaces" && seg.length === 4 && method === "POST") return { status: 201, body: workspace(String(body.name ?? "new-team"), { state: "creating", role: "admin" }) };
    if (seg[3] === "plans" && seg.length === 4 && method === "POST") return { status: 201, body: { ...PLANS[2], id: 5, name: String(body.name ?? "New plan") } };
    if (method === "POST" || method === "PUT") return { status: 200, body: { ok: true } };
  }
  return null;
}

/** The gateway's own answer at /gateway/ and a published service's answer below it. */
export function gatewayMock(path: string): Mocked {
  if (path === "/gateway/" || path === "/gateway") return { status: 200, body: { status: "ok", source: "catalyx-gateway" } };
  const [, , name, ...rest] = path.split("/");
  return { status: 200, body: { message: `Hello, ${rest.filter(Boolean).pop() ?? "world"}!`, service: name, served_by: "catalyx-hello-7c9d8b6f5-x2k4q", time: NOW.toISOString() } };
}

/** A public CA certificate's text for /ca.crt (not a real certificate). */
export const CA_CRT = "-----BEGIN CERTIFICATE-----\nMIIBsample0000000000000000000000000000000000000000000000000000000\n-----END CERTIFICATE-----\n";
