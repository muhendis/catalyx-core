// Sample answers of the Catalyx API for ui-local.spec.ts, in the real response shapes (core/web/src/api.ts,
// core/api/src). Every GET the screens make has an answer here; a path without one is reported by the walk,
// so a new endpoint is noticed. Nothing here is live data.
//
// Two scenarios (env UI_SCENARIO): `few`, a handful of rows per list (the default), and `many`, a real
// install's size from a seeded generator (the same data in every run): about 60 access tokens, a team
// with 40 notebooks and 25 members, 30 workspaces, 200 audit entries and 22 systems. See many() below.

/** The moment the walk pretends it is (the browser's clock is fixed to it), so screenshots repeat. */
export const NOW = new Date("2026-12-18T09:30:00Z");
export const ORIGIN_ID = "https://id.local.test";
export const AUTHORITY = `${ORIGIN_ID}/realms/catalyx`;
export const NAMESPACE = "ai-platform-poc";
export const ENVIRONMENT = "catalyx.local.test";
const KUBEFLOW = "https://kubeflow.local.test";

export const SCENARIO: "few" | "many" = process.env.UI_SCENARIO === "many" ? "many" : "few";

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

// ------------------------------------------------------------------ the `many` scenario
// A real install's size, to see whether the lists hold up: generated with a fixed seed, so every run
// shows the same rows. Long names and texts, every state, and systems the web app has no icon for.

/** mulberry32: a small seeded random number generator. */
function seeded(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)];
  const some = <T>(list: readonly T[], n: number): T[] => {
    const left = [...list];
    const out: T[] = [];
    while (out.length < n && left.length) out.push(left.splice(Math.floor(next() * left.length), 1)[0]);
    return out;
  };
  return { next, int, pick, some, chance: (p: number) => next() < p };
}

function many() {
  const r = seeded(20261218);
  const FIRST = ["elif", "mert", "zeynep", "can", "ayse", "burak", "emre", "selin", "deniz", "ece", "kerem", "irem", "onur", "gizem", "tolga", "melis", "baris", "ceren", "serkan", "nazli", "hakan", "pinar", "volkan", "sevgi", "alexander-maximilian"];
  const LAST = ["kaya", "aydin", "demir", "yilmaz", "celik", "sahin", "arslan", "ozturk", "kilic", "dogan", "aslan", "cetin", "kara", "koc", "kurt", "ozdemir", "polat", "erdogan", "von-hohenstaufen"];
  const people = ["elif.kaya", "mert.aydin", "zeynep.demir", "can.yilmaz", "ayse.celik", "burak.sahin", "emre.arslan", "selin.ozturk"];
  while (people.length < 44) {
    const p = `${r.pick(FIRST)}.${r.pick(LAST)}`;
    if (!people.includes(p)) people.push(p);
  }

  // ---- gateway services (12) and access tokens (60)
  const services = [
    ...SERVICES,
    service("fraud-score", { description: "Fraud probability for a payment", requestsPerMinute: 3000, owner: "zeynep.demir" }),
    service("address-normalizer", { description: "Turns a free-text address into fields", owner: "deniz.kilic" }),
    service("speech-to-text", { description: "Call recordings to text, Turkish and English", timeoutSeconds: 120, requestsPerMinute: 60 }),
    service("call-summarizer", { description: "Summary and next step of a call-centre conversation", timeoutSeconds: 90 }),
    service("sentiment", { description: "Sentiment of a message", requestsPerMinute: 6000 }),
    service("tariff-recommender", { description: "The next best tariff for a subscriber", owner: "emre.arslan" }),
    service("kyc-check", { description: "Checks an identity document against the form", owner: "can.yilmaz" }),
    service("network-anomaly-detector", { description: "Flags cells whose counters leave their usual band", status: "pending", owner: "onur.koc", requestedAt: ago(30), approvedBy: null, approvedAt: null }),
  ];
  const approved = services.filter((s) => s.status === "approved").map((s) => s.name);
  const PROGRAM = ["reports", "billing", "crm", "ivr", "campaign", "churn", "fraud", "netops", "legal", "finance", "data-lake", "mobile-app", "web-portal", "chatbot", "partner-api", "retention", "collections", "roaming"];
  const PART = ["app", "job", "bot", "etl", "dashboard", "sync", "batch", "worker", "gateway", "export"];
  const WHAT = [
    "Nightly churn report",
    "Teams bot of the legal team",
    "Scores every new subscriber before activation",
    "Capacity test",
    "Feeds the call-centre desktop with the next best offer for the subscriber on the line, and writes the outcome back for the weekly model refresh",
    "Hourly sync to the data lake",
    "Proof of concept for the retention squad",
    "Replaced by the new pipeline",
    "Batch OCR of supplier invoices, month end",
    "Partner integration, production",
    null,
    null,
  ];
  const names = ["reports-app", "contract-bot", "customer-360-nightly-reconciliation-job-eu-west-production", "x"];
  while (names.length < 60) {
    const n = `${r.pick(PROGRAM)}-${r.pick(PART)}${r.chance(0.25) ? `-${r.pick(["dev", "test", "prod", "v2", "2025"])}` : ""}`;
    if (!names.includes(n)) names.push(n);
  }
  const soon = [2, 5, 9, 12, 13];
  const tokens = names.map((name, i) => {
    const status = i < 36 ? "active" : i < 46 ? "expired" : "revoked";
    const created = r.int(2, 400);
    const expiresAt = status === "expired" ? ago(24 * r.int(1, 120)) : status === "revoked" ? (r.chance(0.3) ? null : ahead(r.int(10, 200))) : i < soon.length ? ahead(soon[i]) : i % 12 === 7 ? null : ahead(r.int(20, 330));
    const used = status === "active" ? (r.chance(0.12) ? null : ago(r.next() * 24 * 20)) : r.chance(0.2) ? null : ago(24 * r.int(20, 200));
    return credential(name, {
      description: i === 2 ? WHAT[4] : r.pick(WHAT),
      services: i === 2 ? approved.slice(0, 9) : r.some(approved, r.pick([1, 1, 1, 2, 2, 3])),
      owner: i < 9 ? "elif.kaya" : r.pick(people),
      requestsPerMinute: r.pick([0, 60, 300, 600, 600, 1200, 6000, 25000]),
      createdAt: ago(24 * created),
      expiresAt,
      lastUsedAt: used,
      status,
      ...(status === "revoked"
        ? { revokedAt: ago(24 * r.int(1, 90)), revokedBy: r.pick(["mert.aydin", "zeynep.demir", "catalyx"]), revokedReason: r.pick(["The dashboard was retired", "Its owner lost access to churn-scoring", "Secret was pasted into a ticket", "Project ended", null]) }
        : {}),
    });
  });
  // As the API lists them: by name.
  tokens.sort((a, b) => a.name.localeCompare(b.name));
  const credentials = (who: string, admin: boolean): unknown[] => (admin ? tokens : tokens.map((t) => ({ ...t, owner: who })));

  // ---- teams, their members and notebooks
  const TEAMS: [string, string, string][] = [
    ["fraud-ml", "Fraud ML", "Team GPU"],
    ["churn-analytics", "Churn Analytics", "Team"],
    ["contract-search", "Contract Search", "Team"],
    ["pricing-lab", "Pricing Lab", "Team"],
    ["customer-360", "Customer 360 and Next Best Offer", "Team Large"],
    ["call-center-nlp", "Call Center NLP", "Team GPU"],
    ["network-anomaly", "Network Anomaly Detection", "Team GPU Large"],
    ["tariff-optimizer", "Tariff Optimizer", "Team"],
    ["credit-risk", "Credit Risk", "Team"],
    ["iot-telemetry", "IoT Telemetry", "Team Large"],
    ["marketing-mix", "Marketing Mix", "Team"],
    ["data-platform", "Data Platform", "Team Large"],
    ["genai-sandbox", "GenAI Sandbox", "Team GPU"],
  ];
  const TEAM_STATE: Record<string, [string, string | null]> = {
    "contract-search": ["creating", null],
    "pricing-lab": ["archived", "The project ended in November"],
    "iot-telemetry": ["failed", "The team volume is not bound: the class ocs-storagecluster-cephfs has no room left"],
    "marketing-mix": ["archived", "Merged into Customer 360"],
    "genai-sandbox": ["creating", null],
  };
  const sizeOf: Record<string, number> = { "fraud-ml": 25, "customer-360": 14, "data-platform": 11 };
  const members: Record<string, ReturnType<typeof member>[]> = {};
  TEAMS.forEach(([name], t) => {
    const n = sizeOf[name] ?? r.int(2, 8);
    const base = name === "fraud-ml" ? ["elif.kaya", "zeynep.demir", "can.yilmaz", "ayse.celik", "burak.sahin"] : name === "churn-analytics" ? ["zeynep.demir", "elif.kaya"] : ["elif.kaya"];
    const list = [...base, ...r.some(people.filter((p) => !base.includes(p)), n - base.length)];
    members[name] = list.map((p, i) => {
      const role = i === 0 || (i === 1 && n > 10) ? "lead" : i % 7 === 3 ? "viewer" : "member";
      const state = n > 6 && i >= n - 4 ? (i === n - 1 ? "offboarded" : "left") : "active";
      return member(t + 2, p, name === "churn-analytics" && p === "elif.kaya" ? "viewer" : role, state);
    });
  });

  const NB = ["train", "eda", "features", "labeling", "embeddings", "eval", "report", "scratch", "tuning", "backfill", "explain", "ablation", "weekly-refresh", "graph", "survival", "baseline", "serving-test", "data-quality"];
  const NB_TAIL = ["xgb", "gpu", "v2", "2026", "q4", "prod", "draft", "lgbm", "bert", "tmp"];
  const STATES: [string, string | null][] = [
    ["running", null],
    ["running", null],
    ["running", null],
    ["stopped", null],
    ["stopped", "Stopped by its owner"],
    ["stopped", null],
    ["starting", "Pulling the image"],
    ["stopping", null],
    ["error", "0/6 nodes are available: 6 Insufficient nvidia.com/gpu"],
    ["error", "The image could not be pulled: registry.local.test/notebooks/jupyter-pytorch-cuda-full:v1.10.0 not found"],
  ];
  const teamNotebooks: Record<string, Record<string, unknown>[]> = {};
  const nbCount: Record<string, number> = { "fraud-ml": 40, "customer-360": 18, "data-platform": 12, "contract-search": 0, "genai-sandbox": 0, "pricing-lab": 3, "marketing-mix": 0 };
  for (const [name] of TEAMS) {
    const who = members[name].filter((m) => m.state === "active" && m.role !== "viewer").map((m) => m.username);
    const used = new Set<string>();
    const list: Record<string, unknown>[] = [];
    const n = nbCount[name] ?? r.int(1, 7);
    while (list.length < n) {
      const nb = `${r.pick(NB)}-${r.pick(NB_TAIL)}${r.chance(0.15) ? "-with-a-rather-long-descriptive-name" : ""}`.slice(0, 40);
      if (used.has(nb)) continue;
      used.add(nb);
      const i = list.length;
      const [status, message] = name === "pricing-lab" ? STATES[3] : name === "fraud-ml" && i < 3 ? STATES[[0, 6, 3][i]] : r.pick(STATES);
      const gpu = name.includes("ml") || name.includes("nlp") || name.includes("anomaly") ? r.pick([0, 0, 1, 2]) : 0;
      const vscode = r.chance(0.3);
      // The developer of the walk owns the first four in Fraud ML.
      const others = who.filter((p) => p !== "elif.kaya");
      const owner = name === "fraud-ml" && i < 4 ? "elif.kaya" : r.pick(others.length ? others : ["elif.kaya"]);
      list.push(
        notebook(name, nb, {
          owner: `${owner}@example.com`,
          ownerSub: `sub-${owner}`,
          kind: vscode ? "vscode" : "jupyter",
          image: vscode ? IMAGES[3].image : gpu ? IMAGES[1].image : IMAGES[0].image,
          imageKey: vscode ? "vscode-python" : gpu ? "jupyter-pytorch" : "jupyter-scipy",
          cpu: r.pick(["500m", "1", "2", "4", "8", "16"]),
          memory: r.pick(["2Gi", "4Gi", "8Gi", "16Gi", "32Gi", "64Gi"]),
          gpu,
          status,
          message,
          createdAt: ago(r.next() * 24 * 120),
          volumes: [`home-${owner.replace(/\./g, "-")}`, "team-shared"],
        }),
      );
    }
    teamNotebooks[name] = list;
  }
  const notebooksMany = (ws: string, self: { username: string; email: string }): Record<string, unknown>[] =>
    ws.startsWith("u-") ? notebooksOf(ws, self) : (teamNotebooks[ws] ?? []).map((n) => ({ ...n, mine: n.ownerSub === `sub-${self.username}` }));

  const ROLES_MINE: Record<string, string> = { "fraud-ml": "lead", "churn-analytics": "viewer", "data-platform": "viewer", "credit-risk": "lead" };
  const myMany = (username: string, admin: boolean) => {
    const mine = personalName(username);
    return [
      workspace(mine, { displayName: "Personal", kind: "personal", namespace: `${NAMESPACE}-${mine}`, role: "owner", plan: "Personal", kubeflowUrl: `${KUBEFLOW}/?ns=${NAMESPACE}-${mine}` }),
      ...TEAMS.filter(([name]) => name !== "genai-sandbox").map(([name, displayName, plan]) =>
        workspace(name, { displayName, plan, role: name === "fraud-ml" && admin ? "admin" : (ROLES_MINE[name] ?? "member"), state: TEAM_STATE[name]?.[0] ?? "ready", stateReason: TEAM_STATE[name]?.[1] ?? null }),
      ),
    ];
  };

  const pct = (hard: number, unit: string, p: number): [string, string] => [`${Math.round((hard * p) / 100)}${unit}`, `${hard}${unit}`];
  const quotaMany = (ws: string): unknown => {
    if (ws.startsWith("u-")) return QUOTAS.personal;
    if (TEAM_STATE[ws]?.[0] === "creating" || TEAM_STATE[ws]?.[0] === "failed") return null;
    if (QUOTAS[ws] && ws !== "fraud-ml") return QUOTAS[ws];
    const q = seeded(ws.length * 7919 + ws.charCodeAt(0));
    const gpus = ws === "fraud-ml" || ws.includes("nlp") || ws.includes("anomaly") ? 8 : 0;
    return quota(pct(128, "", ws === "fraud-ml" ? 93 : q.int(5, 97)), pct(512, "Gi", q.int(5, 97)), pct(gpus, "", gpus ? q.int(25, 100) : 0), pct(2000, "Gi", q.int(10, 95)), [String(teamNotebooks[ws]?.length ?? 0), "48"]);
  };

  // ---- the console: every workspace (30), every notebook, plans (12), exceptions (15)
  const personal = people.slice(0, 17);
  const PERSONAL_STATE: Record<string, [string, string | null]> = {
    "selin.ozturk": ["failed", "The home volume is not bound: no storage left in the class"],
    "tolga.kurt": ["creating", null],
    "burak.sahin": ["archived", "Left the company"],
    "emre.arslan": ["deleting", null],
  };
  const adminWorkspaces = [
    ...TEAMS.map(([name, displayName, plan], i) =>
      workspace(name, {
        displayName,
        plan,
        role: "admin",
        state: TEAM_STATE[name]?.[0] ?? "ready",
        stateReason: TEAM_STATE[name]?.[1] ?? null,
        owner: null,
        createdAt: ago(24 * (20 + i * 23)),
        members: members[name],
        quota: quotaMany(name),
        awaitingDeletion: name === "pricing-lab" || name === "marketing-mix" ? 1 : name === "fraud-ml" ? 2 : 0,
      }),
    ),
    ...personal.map((p, i) => {
      const name = personalName(p);
      const q = seeded(i + 11);
      const [state, stateReason] = PERSONAL_STATE[p] ?? ["ready", null];
      return workspace(name, {
        displayName: p,
        kind: "personal",
        namespace: `${NAMESPACE}-${name}`,
        role: "admin",
        state,
        stateReason,
        plan: i % 5 === 2 ? "Personal GPU" : i % 9 === 4 ? "Personal Large" : "Personal",
        owner: p,
        createdAt: ago(24 * (3 + i * 17)),
        members: [member(100 + i, p, "owner", state === "archived" ? "offboarded" : "active")],
        quota: state === "ready" ? quota(pct(8, "", q.int(0, 100)), pct(32, "Gi", q.int(0, 99)), ["0", "0"], pct(25, "Gi", q.int(10, 96)), [String(q.int(0, 5)), "5"]) : null,
        awaitingDeletion: state === "archived" ? 1 : 0,
      });
    }),
  ];
  const adminNotebooks = [
    ...["u-elif-kaya", "u-zeynep-demir", "u-can-yilmaz"].flatMap((ws) => notebooksOf(ws, PEOPLE.developer).map((n) => ({ ...n, mine: undefined, workspace: ws }))),
    ...TEAMS.flatMap(([name]) => (teamNotebooks[name] ?? []).map((n) => ({ ...n, workspace: name }))),
  ];

  const plans = [
    ...PLANS,
    { id: 5, name: "Personal Large", kind: "personal", limits: limits({ cpuPerNotebook: "8", memoryPerNotebook: "32Gi", totalCpu: "16", totalMemory: "64Gi", homeSize: "100Gi" }), updatedAt: ago(24 * 33) },
    { id: 6, name: "Team Large", kind: "team", limits: limits({ ...TEAM_LIMITS, totalCpu: "128", totalMemory: "512Gi", totalNotebooks: 48, sharedSize: "1Ti" }), updatedAt: ago(24 * 14) },
    { id: 7, name: "Team GPU Large", kind: "team", limits: limits({ ...GPU_TEAM_LIMITS, totalCpu: "256", totalMemory: "1Ti", totalGpu: 16, gpuPerNotebook: 4, totalNotebooks: 48, sharedSize: "2Ti" }), updatedAt: ago(24 * 4) },
    { id: 8, name: "Personal Trial", kind: "personal", limits: limits({ notebooksPerPerson: 1, runningPerPerson: 1, cpuPerNotebook: "2", memoryPerNotebook: "4Gi", totalCpu: "2", totalMemory: "4Gi", totalNotebooks: 1, homeSize: "5Gi" }), updatedAt: ago(24 * 120) },
    { id: 9, name: "Team Workshop (training rooms, two weeks)", kind: "team", limits: limits({ ...TEAM_LIMITS, totalNotebooks: 30, notebooksPerPerson: 1 }), updatedAt: ago(24 * 75) },
    { id: 10, name: "Personal GPU Large", kind: "personal", limits: limits({ cpuPerNotebook: "16", memoryPerNotebook: "64Gi", gpuPerNotebook: 2, totalCpu: "32", totalMemory: "128Gi", totalGpu: 2, images: ["jupyter-scipy", "jupyter-pytorch", "vscode-python"] }), updatedAt: ago(24 * 2) },
    { id: 11, name: "Team Read-only", kind: "team", limits: limits({ ...TEAM_LIMITS, notebooksPerPerson: 0, runningPerPerson: 0, totalNotebooks: 0 }), updatedAt: ago(24 * 200) },
    { id: 12, name: "Team CPU Heavy", kind: "team", limits: limits({ ...TEAM_LIMITS, cpuPerNotebook: "32", memoryPerNotebook: "128Gi", totalCpu: "256", totalMemory: "1Ti" }), updatedAt: ago(24 * 50) },
  ];

  const REASONS = [
    "Fine-tuning for the graph model, until the end of the quarter",
    "Year-end campaign scoring",
    "Large parquet extracts from the data lake",
    "Workshop week: forty participants, one notebook each",
    "Regulator's audit: the whole year's call records have to be re-scored before the hearing, and the team needs room for the intermediate tables",
    "Temporary, until the Team Large plan is approved",
    "GPU benchmark for the purchasing decision",
  ];
  const PATCHES = [{ gpuPerNotebook: 4, memoryPerNotebook: "128Gi" }, { totalCpu: "48", totalNotebooks: 16 }, { homeSize: "50Gi" }, { totalGpu: 8 }, { cpuPerNotebook: "32", memoryPerNotebook: "128Gi", totalCpu: "256", totalMemory: "1Ti", totalNotebooks: 60, sharedSize: "2Ti" }, { runningPerPerson: 4 }, { notebooksPerPerson: 10, runningPerPerson: 5 }];
  const exceptions = Array.from({ length: 15 }, (_, i) => {
    const team = TEAMS[i % 9][0];
    const person = i % 3 === 0 ? r.pick(members[team]).username : null;
    const personalWs = i % 5 === 4;
    return {
      id: 40 - i,
      workspaceId: i + 1,
      workspace: personalWs ? personalName(personal[i]) : team,
      personSub: person && !personalWs ? `sub-${person}` : null,
      personName: personalWs ? null : person,
      limits: PATCHES[i % PATCHES.length],
      reason: REASONS[i % REASONS.length],
      setBy: r.pick(["mert.aydin", "zeynep.demir"]),
      until: i % 4 === 3 ? null : i < 3 ? ahead([3, 9, 13][i]) : ahead(r.int(20, 180)),
      createdAt: ago(24 * r.int(1, 90)),
    };
  });

  // ---- awaiting deletion (12 open, 14 decided) and the audit log (200)
  const WHYS = ["left-team", "user-disabled", "team-archived", "requested", "user-deleted"];
  const NOTES = ["Moved to the network team; his results are in the shared volume", null, "The project ended in November", "Demo for the board, no longer needed", "Asked by the team lead after the reorganisation; the models were exported to the registry first", null];
  const deletionsOpen = Array.from({ length: 12 }, (_, i) => {
    const team = TEAMS[(i * 5) % TEAMS.length][0];
    const wsKind = i % 4 === 0;
    const person = r.pick(members[team]).username;
    return deletion(60 - i, {
      kind: wsKind ? "workspace" : "home",
      workspace: wsKind ? ["pricing-lab", "marketing-mix", "demo-2025"][i / 4] : team,
      namespace: `${NAMESPACE}-ws-${wsKind ? ["pricing-lab", "marketing-mix", "demo-2025"][i / 4] : team}`,
      personName: wsKind ? null : person,
      reason: wsKind ? (i === 8 ? "requested" : "team-archived") : WHYS[i % 2],
      note: NOTES[i % NOTES.length],
      requestedBy: i % 3 === 1 ? "catalyx" : r.pick(["elif.kaya", "mert.aydin", "zeynep.demir"]),
      requestedAt: ago([0.4, 4, 9, 30, 52, 24 * 3, 24 * 6, 24 * 9, 24 * 14, 24 * 21, 24 * 33, 24 * 61][i]),
      state: "pending",
      firstApprover: i === 3 || i === 9 ? "zeynep.demir" : null,
      volumes: wsKind
        ? [{ name: "team-shared", size: "200Gi" }, ...r.some(people, r.int(2, 7)).map((p) => ({ name: `home-${p.replace(/\./g, "-")}`, size: r.pick(["20Gi", "50Gi"]) }))]
        : [{ name: `home-${person.replace(/\./g, "-")}`, size: r.pick(["20Gi", "50Gi", "100Gi"]) }],
    });
  });
  const deletionsDone = Array.from({ length: 14 }, (_, i) => {
    const team = r.pick(TEAMS)[0];
    const state = ["deleted", "kept", "cancelled", "deleted"][i % 4];
    const days = 12 + i * 9;
    return deletion(40 - i, {
      kind: i % 5 === 0 ? "workspace" : "home",
      workspace: i % 5 === 0 ? `demo-${2025 - (i % 3)}-${i}` : team,
      namespace: `${NAMESPACE}-ws-${i % 5 === 0 ? `demo-${2025 - (i % 3)}-${i}` : team}`,
      personName: i % 5 === 0 ? null : r.pick(people),
      reason: WHYS[i % WHYS.length],
      note: NOTES[(i + 2) % NOTES.length],
      requestedBy: r.pick(["elif.kaya", "catalyx", "can.yilmaz"]),
      requestedAt: ago(24 * (days + 2)),
      state,
      firstApprover: state === "deleted" ? "zeynep.demir" : null,
      decidedBy: state === "cancelled" ? "catalyx" : "mert.aydin",
      decidedAt: ago(24 * days),
      decisionReason: state === "deleted" ? "Confirmed with the team lead" : state === "kept" ? "She is back on the team in January" : "The account was enabled again",
    });
  });

  const ACTIONS: [string, () => [string, unknown]][] = [
    ["notebook.create", () => { const t = r.pick(TEAMS)[0]; return [`${t}/${r.pick(NB)}-${r.pick(NB_TAIL)}`, { image: r.pick(["jupyter-scipy", "jupyter-pytorch", "vscode-python"]), cpu: r.pick(["2", "8", "16"]), memory: r.pick(["8Gi", "32Gi", "64Gi"]), gpu: r.pick([0, 0, 1, 2]) }]; }],
    ["notebook.stop", () => [`${r.pick(TEAMS)[0]}/${r.pick(NB)}-${r.pick(NB_TAIL)}`, { owner: r.pick(people) }]],
    ["notebook.start", () => [`${r.pick(TEAMS)[0]}/${r.pick(NB)}-${r.pick(NB_TAIL)}`, null]],
    ["notebook.delete", () => [`${r.pick(TEAMS)[0]}/${r.pick(NB)}-${r.pick(NB_TAIL)}`, { owner: r.pick(people) }]],
    ["member.set", () => [r.pick(TEAMS)[0], { person: r.pick(people), role: r.pick(["member", "viewer", "lead"]) }]],
    ["member.remove", () => [r.pick(TEAMS)[0], { person: r.pick(people) }]],
    ["exception.set", () => [r.pick(TEAMS)[0], { ...r.pick(PATCHES), until: "2027-01-17", reason: r.pick(REASONS) }]],
    ["exception.remove", () => [r.pick(TEAMS)[0], { id: r.int(1, 40) }]],
    ["deletion.request", () => [r.pick(TEAMS)[0], { kind: "home", person: r.pick(people), reason: r.pick(WHYS) }]],
    ["deletion.approve", () => [r.pick(TEAMS)[0], { id: r.int(20, 60), first: true }]],
    ["deletion.delete", () => [r.pick(TEAMS)[0], { id: r.int(20, 60), volumes: ["team-shared", "home-emre-arslan", "home-ayse-celik"], reason: "Confirmed with the team lead" }]],
    ["deletion.keep", () => [r.pick(TEAMS)[0], { id: r.int(20, 60), reason: "She is back on the team in January" }]],
    ["workspace.create", () => [r.pick(TEAMS)[0], { plan: r.pick(["Team", "Team GPU", "Team Large"]), lead: r.pick(people) }]],
    ["workspace.archive", () => [r.pick(TEAMS)[0], { reason: "The project ended in November" }]],
    ["workspace.plan", () => [r.pick(TEAMS)[0], { plan: "Team Large" }]],
    ["plan.update", () => [r.pick(plans).name, { totalGpu: 4, gpuPerNotebook: 2 }]],
    ["image.put", () => [r.pick(IMAGES).key, { enabled: r.chance(0.5) }]],
    ["settings.update", () => ["workspaces", { fourEyes: true }]],
  ];
  // Notebook and member changes are the bulk of a real log.
  const weight = [9, 8, 6, 3, 5, 2, 2, 1, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1];
  const bag = ACTIONS.flatMap((a, i) => Array.from({ length: weight[i] }, () => a));
  let hours = 0.2;
  const audit = Array.from({ length: 200 }, (_, i) => {
    const [action, make] = r.pick(bag);
    const [target, detail] = make();
    hours += r.next() * 9;
    const actor = /^(plan|image|settings|workspace|exception)\./.test(action) || action.startsWith("deletion.d") || action === "deletion.keep" ? r.pick(["mert.aydin", "zeynep.demir"]) : action === "deletion.request" && r.chance(0.4) ? "catalyx" : r.pick(people.slice(0, 16));
    return { id: 5000 - i, at: ago(hours), actor, action, target, detail };
  });

  // ---- systems (22): the nine of today, and what add-ons to come would add (ids the app has no icon for)
  const sys = (id: string, name: string, group: string, purpose: string, state: string, summary: string, latency_ms: number | null, url: string | null, details: [string, string][]) => ({ id, name, group, purpose, state, summary, latency_ms, url, details });
  const svc = (ns: string, name: string, port: number, path: string) => `GET http://${name}.${NAMESPACE}-${ns}.svc:${port}${path}`;
  const nine = systems(true).systems;
  const more = [
    sys("redis", "Redis", "core", "Shared counters for the gateway's rate limits across its pods.", "ok", "Answers PING", 1, null, [["Checked", "PING on catalyx-redis:6379"]]),
    sys("argocd", "Argo CD", "addon", "Rolls approved changes out to the cluster from Git.", "ok", "Answers, 41 applications synced", 22, "https://argocd.local.test", [["Checked", svc("gitops", "argocd-server", 80, "/healthz")], ["Applications", "41 synced, 0 degraded"]]),
    sys("gitlab", "GitLab", "addon", "The Git server: every change from chat becomes a merge request.", "ok", "Answers", 48, "https://gitlab.local.test", [["Checked", "GET https://gitlab.local.test/-/readiness"]]),
    sys("mlflow", "MLflow", "addon", "Experiment tracking and the model registry.", "off", "Not checked yet: the API has no route to its namespace", null, null, [["Namespace", `${NAMESPACE}-mlflow`]]),
    sys("vault", "Vault", "addon", "Secrets for the workloads: database passwords, API keys, certificates.", "ok", "Unsealed, answers", 7, "https://vault.local.test", [["Checked", svc("vault", "vault", 8200, "/v1/sys/health")], ["Sealed", "no"]]),
    sys("harbor", "Harbor", "addon", "The image registry of the platform, with vulnerability scans.", "down", "Answers HTTP 503: the registry's storage is read-only", 310, "https://harbor.local.test", [["Checked", svc("harbor", "harbor-core", 80, "/api/v2.0/health")], ["Error", "HTTP 503 Service Unavailable: {\"status\":\"unhealthy\",\"components\":[{\"name\":\"registry\",\"status\":\"unhealthy\",\"error\":\"failed to check health: storage backend is read-only\"}]}"]]),
    sys("minio", "MinIO", "addon", "Object storage for datasets, models and pipeline artefacts.", "off", "Not installed: SeaweedFS serves the objects here", null, null, []),
    sys("prometheus", "Prometheus", "addon", "Metrics of every component, and the alert rules.", "ok", "Answers, 212 targets up", 12, null, [["Checked", svc("observability", "catalyx-prometheus", 9090, "/-/ready")], ["Targets", "212 up, 0 down"]]),
    sys("loki", "Loki", "addon", "The logs of every pod, kept 30 days.", "ok", "Answers", 15, null, [["Checked", svc("observability", "catalyx-loki", 3100, "/ready")]]),
    sys("alertmanager", "Alertmanager", "addon", "Sends alerts by e-mail and to Teams.", "ok", "Answers, 2 alerts firing", 6, null, [["Checked", svc("observability", "catalyx-alertmanager", 9093, "/-/ready")], ["Firing", "2"]]),
    sys("tempo", "Tempo", "addon", "Traces of requests across the gateway and the services.", "off", "Not installed", null, null, []),
    sys("kafka", "Kafka", "addon", "Event streams between the data platform and the models.", "down", "Does not answer", 2000, null, [["Checked", "metadata request to catalyx-kafka-bootstrap:9092"], ["Error", "no answer within 2 s"]]),
    sys("gpu-operator", "NVIDIA GPU Operator", "addon", "Drivers and the device plugin on the GPU nodes.", "off", "Not checked yet: the API may not read its namespace", null, null, [["Namespace", "nvidia-gpu-operator"]]),
  ];
  const allSystems = [...nine.filter((s) => s.group === "core"), ...more.filter((s) => s.group === "core"), ...nine.filter((s) => s.group === "addon"), ...more.filter((s) => s.group === "addon")];

  return {
    services,
    credentials,
    plans,
    exceptions,
    adminWorkspaces,
    adminNotebooks,
    deletionsOpen,
    deletionsDone,
    audit,
    adminStatus: { ...ADMIN_STATUS, gateway: { loaded: true, published: approved.length, waiting: services.length - approved.length, error: null } },
    systems: (admin: boolean) => ({ checked_at: NOW.toISOString(), systems: admin ? allSystems : allSystems.map((s) => ({ ...s, url: null, details: [] })) }),
    myWorkspaces: myMany,
    notebooksOf: notebooksMany,
    members: (ws: string): unknown[] => members[ws] ?? [],
    limitsOf: (ws: string) => (ws.startsWith("u-") ? limits() : { ...(ws === "fraud-ml" ? GPU_TEAM_LIMITS : TEAM_LIMITS), totalNotebooks: 48 }),
    quotaOf: quotaMany,
  };
}

// ------------------------------------------------------------------ app hosting (core/api/src/hosting/api.rs)

const appsNs = (team: string) => `${NAMESPACE}-apps-${team}`;
const registry = (team: string) => `image-registry.openshift-image-registry.svc:5000/${appsNs(team)}/`;

/** The caller's teams as /api/v1/apps lists them: the roles of myWorkspaces(), every state. */
function appTeams(admin: boolean) {
  const team = (name: string, displayName: string, role: string, o: Record<string, unknown> = {}) => ({
    name,
    displayName,
    role: admin ? "admin" : role,
    state: "ready",
    namespace: appsNs(name),
    registries: [registry(name)],
    plan: { cpu: "8", memory: "32Gi", gpu: 0 },
    ...o,
  });
  return [
    team("fraud-ml", "Fraud ML", "lead", { plan: { cpu: "16", memory: "64Gi", gpu: 2 } }),
    team("churn-analytics", "Churn Analytics", "viewer"),
    team("contract-search", "Contract Search", "member", { state: "creating" }),
  ];
}

type AppState = "running" | "deploying" | "degraded" | "failed" | "missing" | "stopped" | "unknown";
const hosted = (name: string, team: string, o: { protocol?: string; description?: string | null; revision?: number; state?: AppState; reason?: string | null; ready?: number; wanted?: number; gateway?: string; changed?: number; by?: string } = {}) => {
  const revision = o.revision ?? 1;
  const state = o.state ?? "running";
  const wanted = o.wanted ?? (state === "stopped" ? 0 : 1);
  return {
    name,
    team,
    namespace: appsNs(team),
    protocol: o.protocol ?? "http",
    description: o.description ?? null,
    revision,
    image: `${registry(team)}${name}:v${revision}`,
    createdBy: o.by ?? "elif.kaya",
    createdAt: ago(24 * 21),
    updatedAt: ago(o.changed ?? 26),
    status: { state, reason: o.reason ?? null, revision, ready: o.ready ?? (state === "running" ? wanted : 0), wanted },
    gateway: { path: `/gateway/${name}/`, status: o.gateway ?? "approved" },
  };
};
type Hosted = ReturnType<typeof hosted>;

const APPS_FEW: Hosted[] = [
  hosted("churn-scoring", "churn-analytics", { description: "Churn probability for a subscriber", revision: 4, wanted: 2, by: "zeynep.demir", changed: 50 }),
  hosted("fraud-tools", "fraud-ml", { protocol: "mcp", description: "Payment lookups and fraud rules as tools for assistants", revision: 2, changed: 4 }),
  hosted("dispute-agent", "fraud-ml", { protocol: "a2a", description: "Drafts the answer to a chargeback dispute", revision: 3, state: "deploying", reason: "Rolling out version 3: 1 of 2 new replicas ready", ready: 1, wanted: 2, gateway: "pending", changed: 0.1 }),
  hosted("invoice-ocr", "fraud-ml", { description: "Reads invoice PDFs into fields", state: "failed", reason: "ImagePullBackOff: the image cannot be pulled (manifest unknown)", gateway: "pending", changed: 1.5, by: "can.yilmaz" }),
  hosted("contract-qa", "churn-analytics", { protocol: "mcp", description: "Questions over the contract archive", revision: 2, state: "stopped", changed: 24 * 6 }),
];

/** A real install's size: 36 apps over the three teams, every state, long names. */
function appsMany(): Hosted[] {
  const r = seeded(20261219);
  const WHAT = ["scoring", "search", "agent", "tools", "summarizer", "router", "classifier", "extractor", "assistant", "ranker"];
  const OF = ["churn", "fraud", "invoice", "contract", "tariff", "roaming", "kyc", "call-centre", "network", "billing", "campaign", "retention"];
  const out = [...APPS_FEW, hosted("customer-360-nightly-reconciliation-agent-eu", "fraud-ml", { protocol: "a2a", description: "Reconciles the customer view across billing, CRM and the network inventory every night, and reports what differs", revision: 17, wanted: 3, changed: 3 })];
  while (out.length < 36) {
    const name = `${r.pick(OF)}-${r.pick(WHAT)}${r.chance(0.2) ? "-v2" : ""}`;
    if (out.some((a) => a.name === name)) continue;
    const state = r.pick<AppState>(["running", "running", "running", "running", "running", "stopped", "deploying", "degraded", "failed", "missing"]);
    const wanted = state === "stopped" ? 0 : r.pick([1, 1, 2, 3]);
    out.push(
      hosted(name, r.pick(["fraud-ml", "fraud-ml", "churn-analytics"]), {
        protocol: r.pick(["http", "http", "http", "mcp", "a2a"]),
        description: r.chance(0.8) ? `${name.split("-")[0]} ${name.split("-").slice(1).join(" ")} for the ${r.pick(["call centre", "web portal", "retention squad", "finance team", "network operations"])}` : null,
        revision: r.int(1, 12),
        state,
        wanted,
        ready: state === "degraded" ? wanted - 1 : state === "deploying" ? r.int(0, wanted) : undefined,
        reason:
          state === "failed"
            ? r.pick(["CrashLoopBackOff: the container exits with code 1 (restarted 14 times)", "ImagePullBackOff: the image cannot be pulled (manifest unknown)"])
            : state === "degraded"
              ? "1 replica is not ready: Readiness probe failed: dial tcp 10.128.4.17:8080: connect: connection refused"
              : state === "missing"
                ? "Its Deployment is not in the namespace; a change rolls it out again"
                : state === "deploying"
                  ? "Rolling out a new version"
                  : null,
        gateway: r.chance(0.15) ? "pending" : "approved",
        changed: r.next() * 24 * 40,
        by: r.pick(["elif.kaya", "zeynep.demir", "can.yilmaz", "burak.sahin"]),
      }),
    );
  }
  return out;
}

const APPS: Hosted[] = SCENARIO === "many" ? appsMany() : APPS_FEW;

/** GET /api/v1/apps/<name>/metrics (D93): the last hour at one point a minute, the API's shape. The few
 *  scenario has the observability add-on, many does not (the screen says so instead of drawing). */
function appMetrics(a: Hosted) {
  if (SCENARIO === "many") return { state: "off", reason: "Prometheus does not answer: connection refused" };
  const end = Math.floor(NOW.getTime() / 1000 / 60) * 60;
  const start = end - 3600;
  const seed = a.name.length;
  const up = a.status.state === "running";
  const at = (i: number, f: (i: number) => number): [number, number] => [start + i * 60, up ? Math.max(0, Number(f(i).toFixed(4))) : 0];
  const series = (f: (i: number) => number) => Array.from({ length: 61 }, (_, i) => at(i, f));
  const load = (i: number) => 18 + 10 * Math.sin((i + seed) / 7) + (i > 44 && i < 52 ? 22 : 0) + ((i * 37 + seed) % 5);
  return {
    state: "ok",
    start,
    end,
    step: 60,
    series: {
      requests: series(load),
      errors: series((i) => (i === 47 || i === 48 ? 0.4 : i % 13 === 0 ? 0.05 : 0)),
      latencyP95: series((i) => 80 + load(i) * 2.1),
      cpu: series((i) => 0.08 + load(i) * 0.012),
      memory: series((i) => 310e6 + i * 0.6e6 + load(i) * 1e6),
      replicas: series((i) => (i > 46 && i < 56 ? 3 : 2)),
    },
  };
}

/** GET /api/v1/apps/<name>/logs (D93): newest first, as the API answers Loki's lines. */
function appLogs(a: Hosted, minutes: number) {
  if (SCENARIO === "many") return { state: "off", reason: "Loki does not answer: connection refused" };
  const pods = [`${a.name}-7d9f8c6b5-x2kqp`, `${a.name}-7d9f8c6b5-m8hzt`];
  const msgs = [
    '{"level":"info","msg":"request","method":"POST","path":"/v1/score","status":200,"ms":41}',
    '{"level":"info","msg":"request","method":"POST","path":"/v1/score","status":200,"ms":37}',
    '{"level":"warn","msg":"slow upstream","upstream":"litellm","ms":1840}',
    '{"level":"info","msg":"request","method":"GET","path":"/healthz","status":200,"ms":1}',
    '{"level":"error","msg":"request failed","path":"/v1/score","status":502,"error":"upstream timed out after 30s"}',
    "Started worker 2 of 2 (pid 14)",
  ];
  const lines = Array.from({ length: Math.min(40, minutes) }, (_, i) => ({
    at: String((NOW.getTime() - i * 23_000) * 1_000_000),
    pod: pods[i % 2],
    line: msgs[(i * 5 + 1) % msgs.length],
  }));
  return { state: "ok", minutes, lines };
}

/** GET /api/v1/apps/<name>: the list's entry with the caller's role, spec, versions, pods and events. */
function appDetail(a: Hosted, admin: boolean) {
  const role = appTeams(admin).find((t) => t.name === a.team)?.role ?? "viewer";
  const spec = (n: number) => ({
    image: `${registry(a.team)}${a.name}:v${n}`,
    port: 8080,
    cpu: n >= 3 ? "1" : "500m",
    memory: n >= 3 ? "2Gi" : "1Gi",
    gpu: 0,
    minReplicas: a.status.state === "stopped" && n === a.revision ? 0 : Math.max(1, a.status.wanted),
    maxReplicas: a.name === "churn-scoring" ? 4 : Math.max(1, a.status.wanted),
    targetCpu: 70,
    ...(a.name === "churn-scoring" ? { targetMemory: 85, targetRequests: 40, scaleDownSeconds: 600, healthPath: "/healthz", metricsPath: "/metrics", metricsPort: 9090 } : { scaleDownSeconds: 300 }),
    requestsPerMinute: a.protocol === "http" ? 1200 : 600,
    env: { LOG_LEVEL: "info", MODEL_URL: `http://models.${NAMESPACE}-models.svc/v1/${a.name.split("-")[0]}` },
    secretEnv: a.protocol === "http" ? ["DB_PASSWORD", "PARTNER_API_KEY"] : ["OPENAI_API_KEY"],
  });
  const NOTES = ["First version", "More memory for the bigger model", "Reads the tariff table from the new schema", "Stopped", "Started", "Rolled back to version 2", null];
  const revisions = Array.from({ length: Math.min(a.revision, 8) }, (_, i) => a.revision - i).map((n) => ({
    revision: n,
    spec: spec(n),
    note: n === 1 ? NOTES[0] : a.status.state === "stopped" && n === a.revision ? "Stopped" : NOTES[1 + (n % (NOTES.length - 1))],
    createdBy: n === a.revision ? a.createdBy : "elif.kaya",
    createdAt: n === a.revision ? a.updatedAt : ago(24 * (a.revision - n + 1) * 3),
  }));
  const pod = (i: number, o: Record<string, unknown>) => ({ name: `${a.name}-7c9d8b6f5-${["x2k4q", "p8m3z", "c7v1n", "h4t9w"][i]}`, revision: a.revision, phase: "Running", ready: true, restarts: 0, reason: null, startedAt: ago(20 + i), ...o });
  const pods =
    a.status.state === "stopped"
      ? []
      : a.status.state === "failed"
        ? [pod(0, { phase: "Pending", ready: false, reason: a.status.reason?.split(":")[0] ?? "Error", restarts: a.status.reason?.startsWith("Crash") ? 14 : 0, startedAt: null })]
        : Array.from({ length: a.status.wanted }, (_, i) =>
            i < a.status.ready ? pod(i, a.status.state === "deploying" ? { revision: a.revision - 1 } : {}) : pod(i, { ready: false, phase: a.status.state === "deploying" ? "Pending" : "Running", startedAt: ago(0.05) }),
          );
  const event = (type: string, reason: string, message: string, hours: number, count: number | null = null) => ({ type, reason, message, object: `Pod/${pods[0]?.name ?? a.name}`, count, at: ago(hours) });
  const events =
    a.status.state === "failed"
      ? [
          event("Warning", "Failed", `Failed to pull image "${registry(a.team)}${a.name}:v${a.revision}": manifest unknown`, 0.2, 6),
          event("Normal", "BackOff", `Back-off pulling image "${registry(a.team)}${a.name}:v${a.revision}"`, 0.3, 11),
          event("Normal", "Scheduled", "Successfully assigned the pod to worker-3", 1.5),
        ]
      : a.status.state === "deploying"
        ? [event("Normal", "ScalingReplicaSet", `Scaled up replica set ${a.name}-7c9d8b6f5 to 2`, 0.05), event("Normal", "Pulled", "Container image pulled in 4.2s", 0.04)]
        : a.status.state === "stopped"
          ? []
          : [event("Normal", "Started", "Started container app", 20)];
  return { ...a, role, spec: spec(a.revision), revisions, pods, events };
}

// ------------------------------------------------------------------ the router

/** The lists the router answers with: today's handful, or the generated large install. */
const D =
  SCENARIO === "many"
    ? many()
    : {
        services: SERVICES,
        credentials: (_who: string, _admin: boolean): unknown[] => CREDENTIALS,
        plans: PLANS,
        exceptions: EXCEPTIONS,
        adminWorkspaces: ADMIN_WORKSPACES,
        adminNotebooks: ["u-elif-kaya", "fraud-ml", "churn-analytics"].flatMap((ws) => notebooksOf(ws, PEOPLE.developer).map((n) => ({ ...n, mine: undefined, workspace: ws }))),
        deletionsOpen: DELETIONS_OPEN,
        deletionsDone: DELETIONS_DONE,
        audit: AUDIT,
        adminStatus: ADMIN_STATUS,
        systems,
        myWorkspaces,
        notebooksOf,
        members: (ws: string): unknown[] => MEMBERS[ws] ?? [],
        limitsOf: (ws: string) => (ws === "fraud-ml" ? GPU_TEAM_LIMITS : ws.startsWith("u-") ? limits() : TEAM_LIMITS),
        quotaOf: (ws: string): unknown => (ws.startsWith("u-") ? QUOTAS.personal : (QUOTAS[ws] ?? null)),
      };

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
        return { status: 200, body: D.adminStatus };
      case "/api/systems":
        return { status: 200, body: D.systems(admin) };
      case "/api/gateway/services":
        return { status: 200, body: { services: D.services } };
      case "/api/credentials":
        return { status: 200, body: { credentials: D.credentials(who.username, admin) } };
      case "/api/v1/workspaces":
        return { status: 200, body: { workspaces: D.myWorkspaces(who.username, admin), kubeflowUrl: KUBEFLOW } };
      case "/api/v1/images":
        return { status: 200, body: { images: IMAGES.filter((i) => i.enabled && (query.get("workspace") === "fraud-ml" || i.key !== "jupyter-pytorch")) } };
      case "/api/v1/admin/plans":
        return { status: 200, body: { plans: D.plans } };
      case "/api/v1/admin/images":
        return { status: 200, body: { images: IMAGES } };
      case "/api/v1/admin/exceptions":
        return { status: 200, body: { exceptions: D.exceptions } };
      case "/api/v1/admin/settings":
        return { status: 200, body: SETTINGS };
      case "/api/v1/admin/workspaces":
        return { status: 200, body: { workspaces: D.adminWorkspaces } };
      case "/api/v1/admin/notebooks":
        return { status: 200, body: { notebooks: D.adminNotebooks } };
      case "/api/v1/apps":
        // KEDA installed in the few scenario (requests and an LLM's queue offered), not in many (D89).
        return { status: 200, body: { apps: APPS.filter((a) => admin || appTeams(false).some((t) => t.name === a.team)), teams: appTeams(admin), scaleOnRequests: SCENARIO === "few" } };
      case "/api/v1/admin/deletions":
        return { status: 200, body: { deletions: query.get("all") === "true" ? [...D.deletionsOpen, ...D.deletionsDone] : D.deletionsOpen, fourEyes: SETTINGS.fourEyes } };
      case "/api/v1/admin/audit":
        // As the API pages it: newest first, `limit` entries older than `before`.
        return {
          status: 200,
          body: { entries: (D.audit as { id: number }[]).filter((a) => !query.get("before") || a.id < Number(query.get("before"))).slice(0, Number(query.get("limit") ?? 50)) },
        };
    }
    if (seg[1] === "v1" && seg[2] === "apps" && seg.length === 5 && (seg[4] === "metrics" || seg[4] === "logs")) {
      const a = APPS.find((x) => x.name === seg[3]);
      if (!a) return { status: 404, body: { error: `no app ${seg[3]}`, source: "catalyx-api" } };
      if (seg[4] === "metrics") return { status: 200, body: appMetrics(a) };
      const role = appTeams(admin).find((t) => t.name === a.team)?.role ?? "viewer";
      if (role !== "lead" && role !== "member" && role !== "admin") return { status: 403, body: { error: "an app's logs are for its team's leads and members", source: "catalyx-api" } };
      return { status: 200, body: appLogs(a, Number(query.get("minutes") ?? 60)) };
    }
    if (seg[1] === "v1" && seg[2] === "apps" && seg.length === 4) {
      const a = APPS.find((x) => x.name === seg[3]);
      return a ? { status: 200, body: appDetail(a, admin) } : { status: 404, body: { error: `no app ${seg[3]}`, source: "catalyx-api" } };
    }
    // /api/v1/workspaces/<ws>[/notebooks|/limits|/members]
    if (seg[1] === "v1" && seg[2] === "workspaces" && seg[3]) {
      const ws = D.myWorkspaces(who.username, admin).find((w) => w.name === seg[3]);
      const name = seg[3];
      if (seg.length === 4 && ws) return { status: 200, body: ws };
      if (seg[4] === "notebooks" && seg.length === 5) return { status: 200, body: { notebooks: D.notebooksOf(name, who) } };
      if (seg[4] === "members" && seg.length === 5) return { status: 200, body: { members: D.members(name) } };
      if (seg[4] === "limits" && seg.length === 5) {
        const mine = D.notebooksOf(name, who).filter((n) => n.mine);
        return {
          status: 200,
          body: {
            limits: D.limitsOf(name),
            mine: { notebooks: mine.length, running: mine.filter((n) => n.status === "running" || n.status === "starting").length },
            quota: D.quotaOf(name),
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
  if (seg[1] === "v1" && seg[2] === "apps") {
    const changed = (a: Hosted) => ({ ...a, revision: a.revision + 1, status: { ...a.status, state: "deploying", revision: a.revision + 1 }, updatedAt: NOW.toISOString() });
    const a = APPS.find((x) => x.name === seg[3]);
    if (seg.length === 3 && method === "POST") {
      const made = hosted(String(body.name ?? "new-app"), String(body.team ?? "fraud-ml"), { protocol: String(body.protocol ?? "http"), description: (body.description as string) ?? null, state: "deploying", gateway: "pending", changed: 0 });
      return { status: 201, body: made };
    }
    if (a && seg.length === 4 && method === "PUT") return { status: 200, body: changed(a) };
    if (a && last === "rollback" && method === "POST") return { status: 200, body: changed(a) };
    if (a && seg[4] === "secrets" && method === "PUT") return { status: 204 };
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
