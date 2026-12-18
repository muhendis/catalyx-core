// Sample data for the preview screens (chat, approvals, workspaces, deploys, platform). Not live data: every
// screen that uses it shows a Preview note. The backend that replaces it is planned (docs/overview.md).
import type { Tone } from "../ui";

export type CardKind = "workspace" | "deploy" | "approval" | "report" | "agent";

export interface ResultCard {
  kind: CardKind;
  title: string;
  sub: string;
  tone: Tone;
  state: string;
  repo?: string[];
  actions: string[];
  /** Highlights the card: it waits for someone. */
  waiting?: boolean;
  /** The card links to the approval screen. */
  approval?: boolean;
}

export type Message =
  | { from: "user"; time: string; text: string }
  | { from: "bot"; time: string; text: string; card?: ResultCard; steps?: [string, string][] };

/** A step of a task's way to prod: done, where it is now, or still to come. */
export interface Stage {
  label: string;
  state: "done" | "now" | "next";
  /** What "now" waits for, said after the label. */
  note?: string;
}

export interface Chat {
  id: string;
  title: string;
  tone: Tone;
  state: string;
  /** One line for lists (Home's recent chats). */
  progress: string;
  /** The task's way to prod, shown as steps in the conversation's head; without it, `progress`. */
  stages?: Stage[];
  messages: Message[];
}

export const CHATS: Chat[] = [
  {
    id: "churn",
    title: "Churn model: workspace and deploy",
    tone: "busy",
    state: "Awaiting approval",
    progress: "Workspace ✓ · Code ✓ · Staging ✓ · Prod awaiting approval",
    stages: [
      { label: "Workspace", state: "done" },
      { label: "Code", state: "done" },
      { label: "Staging", state: "done" },
      { label: "Prod", state: "now", note: "awaiting approval" },
    ],
    messages: [
      { from: "user", time: "09:41", text: "Open an H200 workspace for the churn model. Take the code from the vf-ai/churn-model repo." },
      {
        from: "bot",
        time: "09:42",
        text: "Your workspace is ready. I cloned vf-ai/churn-model and created the feature/churn-v3 branch for you.",
        card: {
          kind: "workspace",
          title: "churn-jupyter",
          sub: "JupyterLab · 1x H200 · ready in 42 s",
          tone: "ok",
          state: "Live",
          repo: ["vf-ai/churn-model", "main → feature/churn-v3"],
          actions: ["Open workspace", "Roll back"],
        },
        steps: [
          ["09:41:08", "Project quota checked"],
          ["09:41:30", "vf-ai/churn-model cloned"],
          ["09:41:31", "Branch feature/churn-v3 created"],
          ["09:41:50", "Workspace opened"],
        ],
      },
      { from: "user", time: "10:18", text: "The model is done and committed. Ship it to staging." },
      {
        from: "bot",
        time: "10:20",
        text: "I shipped the latest commit on feature/churn-v3 (a3f9c21) to staging. All checks passed.",
        card: {
          kind: "deploy",
          title: "churn-model-v3",
          sub: "Staging endpoint · 5/5 security checks passed",
          tone: "ok",
          state: "Live",
          repo: ["vf-ai/churn-model", "feature/churn-v3", "a3f9c21"],
          actions: ["Test", "View commit"],
        },
        steps: [
          ["10:18:05", "Read the latest commit a3f9c21 on feature/churn-v3"],
          ["10:18:20", "Dockerfile and serving manifest committed to the branch"],
          ["10:19:02", "Pipeline started: build and sign the image"],
          ["10:19:40", "Security checks passed"],
          ["10:20:05", "Deployed to staging"],
        ],
      },
      { from: "user", time: "10:24", text: "Ship it to prod." },
      {
        from: "bot",
        time: "10:25",
        text: "I opened pull request #42: feature/churn-v3 → main. Prod needs two approvals: the code review and a Catalyx approver. Once it is merged, I start with a canary.",
        card: {
          kind: "approval",
          title: "Prod deploy: churn-model-v3",
          sub: "The canary starts once the pull request is approved and merged",
          tone: "busy",
          state: "Awaiting approval",
          repo: ["vf-ai/churn-model", "feature/churn-v3 → main", "a3f9c21", "PR #42"],
          actions: ["View approval request"],
          waiting: true,
          approval: true,
        },
        steps: [
          ["10:24:20", "Pull request #42 opened, feature/churn-v3 → main"],
          ["10:24:30", "Reviewer assigned"],
          ["10:31:12", "Code review approved"],
          ["10:24:44", "Change record opened, approval requested"],
        ],
      },
    ],
  },
  {
    id: "gpu",
    title: "GPU usage, November",
    tone: "ok",
    state: "Completed",
    progress: "Completed",
    messages: [
      { from: "user", time: "08:09", text: "Summarize my GPU usage for November." },
      {
        from: "bot",
        time: "08:10",
        text: "churn-tahmini used the most GPU in November. I suggest suspending the two idle workspaces.",
        card: {
          kind: "report",
          title: "November GPU usage",
          sub: "4 projects · 1,240 GPU-hours",
          tone: "ok",
          state: "Completed",
          actions: ["Open report", "View by project"],
        },
        steps: [
          ["08:09:12", "GPU metrics read"],
          ["08:09:40", "Totalled by project"],
        ],
      },
    ],
  },
  {
    id: "fatura",
    title: "Invoice classification endpoint",
    tone: "ok",
    state: "Completed",
    progress: "Completed · in prod",
    stages: [
      { label: "Staging", state: "done" },
      { label: "Prod", state: "done" },
    ],
    messages: [
      { from: "user", time: "Yesterday 16:58", text: "Ship fatura-siniflandirma v7 to prod." },
      {
        from: "bot",
        time: "Yesterday 17:24",
        text: "v7 is in prod. The canary completed cleanly.",
        card: {
          kind: "deploy",
          title: "fatura-siniflandirma v7",
          sub: "Prod endpoint · canary finished cleanly",
          tone: "ok",
          state: "Live",
          repo: ["vf-ai/fatura-nlp", "main", "7c1e0b4", "PR #118 merged"],
          actions: ["Open endpoint", "Roll back"],
        },
        steps: [
          ["16:58:30", "Approval received"],
          ["17:05:00", "Canary started at 10%"],
          ["17:24:10", "Traffic at 100%"],
        ],
      },
    ],
  },
  {
    id: "rag",
    title: "rag-asistan new release",
    tone: "idle",
    state: "In progress",
    progress: "In staging · eval running",
    stages: [
      { label: "Code", state: "done" },
      { label: "Staging", state: "now", note: "eval running" },
      { label: "Prod", state: "next" },
    ],
    messages: [
      { from: "user", time: "Yesterday 11:02", text: "Ship rag-asistan v1.5.0 to staging." },
      {
        from: "bot",
        time: "Yesterday 11:03",
        text: "It is in staging. I will let you know when the eval finishes.",
        card: {
          kind: "agent",
          title: "rag-asistan v1.5.0",
          sub: "Staging · eval running",
          tone: "idle",
          state: "Testing",
          repo: ["vf-ai/rag-asistan", "release/1.5.0", "e42d9aa"],
          actions: ["Watch eval", "Stop"],
        },
        steps: [
          ["11:02:20", "Manifest generated"],
          ["11:03:05", "Deployed to staging"],
        ],
      },
    ],
  },
];

/** The reply a new chat gets while the chat is a preview. */
export const PREVIEW_REPLY =
  "This is a preview, so nothing was started. Once chat is connected, I turn a request like this into a change, run the checks, ship it to staging and send prod changes to an approver.";

export const QUICK_ACTIONS = [
  { title: "Open a workspace", sub: "CPU or GPU", prompt: "Open a GPU workspace with JupyterLab for " },
  { title: "Publish a model", sub: "Notebook to endpoint", prompt: "Publish the model in " },
  { title: "Publish an app", sub: "App, API, agent or MCP server", prompt: "Deploy the app in " },
  { title: "My GPU usage", sub: "By project", prompt: "Summarize my GPU usage for this month." },
];

/** A check a prod change passed (or not yet), shown as the evidence an approver decides on. */
export interface Evidence {
  label: string;
  tone: Tone;
  value: string;
  detail: string;
}

export const APPROVAL = {
  title: "Ship churn-model-v3 to prod?",
  requestedBy: "churn-tahmini developer",
  waiting: "waiting 2 hours",
  text: "Pull request #42 merges feature/churn-v3 into main. v3 replaces churn model v2 in prod.",
  /** The task's way to prod: the same steps as the chat that asked for it. */
  stages: CHATS.find((c) => c.id === "churn")?.stages ?? [],
  evidence: [
    { label: "Security checks", tone: "ok", value: "5 of 5 passed", detail: "Code, CVE, policy, signature, license" },
    { label: "Evaluation", tone: "ok", value: "Better than v2", detail: "AUC 0.91 against 0.87, same hold-out set" },
    { label: "Code review", tone: "ok", value: "Approved", detail: "1 reviewer, no open comments" },
    { label: "Staging", tone: "ok", value: "Running for 2 hours", detail: "No errors, latency as in v2" },
  ] as Evidence[],
  /** What approving does, in order: said before the approver confirms. */
  onApprove: [
    "Merges pull request #42 into main",
    "Starts the prod rollout at 10% of traffic",
    "Rolls back to v2 on its own if errors rise",
  ],
  details: [
    ["Repo", "vf-ai/churn-model"],
    ["Branch", "feature/churn-v3 → main"],
    ["Commit", "a3f9c21"],
    ["Requested by", "churn-tahmini developer"],
    ["Prepared by", "Deploy agent"],
    ["Change record", "Opened automatically"],
  ],
};

/** Prod changes decided lately: who decided, when, and why for a rejection. */
export const APPROVALS_DECIDED: { title: string; approved: boolean; by: string; when: string; reason?: string }[] = [
  { title: "fatura-ozet v1.4 to prod", approved: true, by: "mert.aydin", when: "yesterday" },
  { title: "rag-asistan v0.8 to prod", approved: false, by: "zeynep.demir", when: "3 days ago", reason: "Eval below the v0.7 baseline" },
];

export type DeployKind = "Model" | "App" | "Agent" | "MCP server";

export interface Deploy {
  name: string;
  kind: DeployKind;
  when: string;
  protocols: string[];
  repo: string;
  env: "Staging" | "Prod";
  version: string;
  tone: Tone;
  state: string;
  action: string;
  endpoints: [string, string][];
  tools?: { name: string; text: string; write?: boolean }[];
  toolsFrom?: string;
}

export const DEPLOYS: Deploy[] = [
  { name: "churn-model", kind: "Model", when: "4 min ago", protocols: ["REST", "gRPC"], repo: "vf-ai/churn-model · feature/churn-v3 · a3f9c21", env: "Staging", version: "v3", tone: "busy", state: "Awaiting approval", action: "Approve", endpoints: [["REST", "https://churn-model.catalyx.local/v2/models/churn/infer"], ["gRPC", "churn-model.catalyx.local:8081"]] },
  { name: "fatura-siniflandirma", kind: "Model", when: "Yesterday", protocols: ["REST", "gRPC"], repo: "vf-ai/fatura-nlp · main · 7c1e0b4", env: "Prod", version: "v7", tone: "ok", state: "Live", action: "Open", endpoints: [["REST", "https://fatura-siniflandirma.catalyx.local/v2/models/fatura/infer"], ["gRPC", "fatura-siniflandirma.catalyx.local:8081"]] },
  { name: "rag-asistan", kind: "Agent", when: "Yesterday", protocols: ["A2A", "MCP"], repo: "vf-ai/rag-asistan · release/1.5.0 · e42d9aa", env: "Staging", version: "v1.5.0", tone: "idle", state: "Testing", action: "Eval", endpoints: [["A2A", "https://rag-asistan.catalyx.local/a2a"]], toolsFrom: "fatura-mcp", tools: [{ name: "fatura_ara", text: "Gets invoice details by invoice number" }, { name: "musteri_faturalari", text: "Lists the customer's recent invoices" }] },
  { name: "musteri-ozet-ajani", kind: "Agent", when: "5 days ago", protocols: ["A2A", "MCP"], repo: "vf-ai/crm-ozet · main · 5b8a1f0", env: "Prod", version: "v0.9.2", tone: "ok", state: "Live", action: "Open", endpoints: [["A2A", "https://musteri-ozet.catalyx.local/a2a"]], toolsFrom: "crm-mcp", tools: [{ name: "musteri_bul", text: "Finds a customer by number or name" }, { name: "son_etkilesimler", text: "Lists the customer's recent channel interactions" }] },
  { name: "crm-mcp", kind: "MCP server", when: "3 days ago", protocols: ["MCP"], repo: "vf-ai/crm-tools · main · 8d3c51e", env: "Prod", version: "v0.4", tone: "ok", state: "Live", action: "Open", endpoints: [["MCP", "https://crm-mcp.catalyx.local/mcp"]], tools: [{ name: "musteri_bul", text: "Finds a customer by number or name" }, { name: "son_etkilesimler", text: "Lists the customer's recent channel interactions" }, { name: "segment_getir", text: "Returns the customer's segment and plan" }, { name: "not_ekle", text: "Adds a note to the customer record; needs human approval", write: true }] },
  { name: "fatura-mcp", kind: "MCP server", when: "2 days ago", protocols: ["MCP"], repo: "vf-ai/fatura-tools · main · 2e6f0aa", env: "Prod", version: "v1.2", tone: "ok", state: "Live", action: "Open", endpoints: [["MCP", "https://fatura-mcp.catalyx.local/mcp"]], tools: [{ name: "fatura_ara", text: "Gets invoice details by invoice number" }, { name: "musteri_faturalari", text: "Lists the customer's recent invoices" }, { name: "odeme_durumu", text: "Returns the invoice payment status" }, { name: "itiraz_kaydi_olustur", text: "Opens an invoice dispute; needs human approval", write: true }] },
  { name: "churn-dashboard", kind: "App", when: "3 hours ago", protocols: ["REST"], repo: "vf-ai/churn-model · main · c41d7e2", env: "Staging", version: "v0.3", tone: "ok", state: "Live", action: "Open", endpoints: [["REST", "https://churn-dashboard.catalyx.local"]] },
  { name: "kampanya-api", kind: "App", when: "1 week ago", protocols: ["REST", "gRPC"], repo: "vf-ai/kampanya-ml · main · 91b2c3d", env: "Prod", version: "v2.1", tone: "ok", state: "Live", action: "Open", endpoints: [["REST", "https://kampanya-api.catalyx.local/v2"], ["gRPC", "kampanya-api.catalyx.local:9090"]] },
];

export interface PlatformAgent {
  name: string;
  text: string;
  level: "L0" | "L1" | "L2";
  running: boolean;
  last24: string;
  accuracy: string;
  accepted?: string;
  actions?: [string, string, string][];
  access: [string, string][];
}

/** Autonomy levels of the platform agents. */
export const LEVELS: [string, string][] = [
  ["L0", "Shadow mode: suggests, people apply"],
  ["L1", "Acts after a person approves"],
  ["L2", "Acts on its own, within limits"],
];

export const AGENTS: PlatformAgent[] = [
  { name: "Supervisor", text: "Understands requests, hands them to agents", level: "L1", running: true, last24: "212 requests", accuracy: "—", access: [["Model", "platform-llm"], ["Tools", "Catalyx MCP"], ["Data", "Chat history"]] },
  { name: "Workspace agent", text: "Opens and suspends workspaces", level: "L2", running: true, last24: "128 actions", accuracy: "98%", access: [["Model", "platform-llm"], ["Tools", "Catalyx MCP, workspaces"], ["Data", "Quotas"]] },
  { name: "Deploy agent", text: "Prepares manifests and pull requests", level: "L1", running: true, last24: "14 pull requests", accuracy: "95%", access: [["Model", "platform-llm"], ["Tools", "Git, pipelines"], ["Data", "Repos, policies"]] },
  {
    name: "Ops agent",
    text: "Watches the infrastructure, makes suggestions",
    level: "L0",
    running: false,
    last24: "36 suggestions",
    accuracy: "91%",
    accepted: "29 / 36",
    actions: [
      ["Suspend an idle workspace", "Accuracy 94%, above the L2 threshold", "L0"],
      ["Add a replica to an endpoint", "Still measuring", "L0"],
      ["Drain a node", "Fixed: always needs approval", "L1"],
    ],
    access: [["Model", "platform-llm"], ["Tools", "Catalyx MCP, read only"], ["Data", "Metrics, GPU telemetry"]],
  },
  { name: "Capacity agent", text: "GPU and quota allocation", level: "L0", running: false, last24: "9 suggestions", accuracy: "87%", access: [["Model", "platform-llm"], ["Tools", "Catalyx MCP, read only"], ["Data", "Quotas, GPU telemetry"]] },
  { name: "Security agent", text: "Finds policy drift", level: "L0", running: false, last24: "5 findings", accuracy: "—", access: [["Model", "platform-llm"], ["Tools", "Policy engine, read only"], ["Data", "Admission logs"]] },
];

export const SOFTWARE = {
  suggestion: "fatura-siniflandirma is at 91% of its p95 target. The ops agent suggests one more replica on idle H200 capacity.",
  stats: [
    ["Live endpoints", "12", "8 prod · 4 staging"],
    ["p95 latency", "480 ms", "Weighted, last 24 h"],
    ["Error rate", "0.3%", "Below the 1% target"],
    ["Token throughput", "18.4k/s", "Through the AI gateway"],
  ],
  serving: [
    { name: "fatura-siniflandirma", sub: "fatura-nlp · vLLM", compute: "1x H200", p95: 410, slo: 450, throughput: "2.1k tok/s", gpu: "78%", tone: "busy" as Tone, state: "At threshold" },
    { name: "churn-model-v3", sub: "churn-tahmini", compute: "CPU", p95: 95, slo: 300, throughput: "640 req/s", gpu: "—", tone: "ok" as Tone, state: "Live" },
    { name: "platform-llm", sub: "Shared · vLLM", compute: "4x H200", p95: 620, slo: 1200, throughput: "9.8k tok/s", gpu: "64%", tone: "ok" as Tone, state: "Live" },
    { name: "rag-llm", sub: "fatura-nlp · vLLM", compute: "2x H200", p95: 530, slo: 1000, throughput: "5.9k tok/s", gpu: "58%", tone: "ok" as Tone, state: "Live" },
  ],
  services: [
    { group: "Gateway", items: [["API gateway", "Standard ingress", "4.1k req/s", "ok", "Healthy"], ["AI gateway", "Model and MCP routing", "18.4k tok/s", "busy", "Certificate expires in 14 days"], ["Safety layer", "Prompt and output guardrails", "0 failed blocks", "ok", "Healthy"]] },
    { group: "Delivery", items: [["Git", "Repos, pull requests, pipeline triggers", "3 open pull requests", "ok", "Healthy"], ["Build", "Signed images, SBOM", "12 builds today", "ok", "Healthy"], ["Release", "GitOps, canary rollouts", "1 canary running", "ok", "Healthy"]] },
    { group: "Agents and tools", items: [["Agent registry", "A2A agent cards", "6 agents", "ok", "Healthy"], ["MCP registry", "Approved MCP servers", "2 servers", "ok", "Healthy"]] },
    { group: "Observability", items: [["Traces", "Per tenant", "212k traces / day", "ok", "Healthy"], ["Experiments", "Eval and model registry", "5 evals today", "ok", "Healthy"], ["Metrics", "Prometheus, OpenTelemetry", "Scrape OK", "ok", "Healthy"]] },
    { group: "Security", items: [["Identity", "Keycloak · SSO", "—", "ok", "Healthy"], ["Secrets", "Secret store", "—", "ok", "Healthy"], ["Policy", "Admission checks", "0 violations", "ok", "Healthy"]] },
  ] as { group: string; items: [string, string, string, Tone, string][] }[],
  clusters: [
    ["Service hub", "Site A active · Site B standby", "Last DR test 21 days ago"],
    ["Control plane cluster", "Hosted control planes", "etcd backup 12 min ago"],
    ["Tenant 0", "Internal", "38 nodes · 16 GPU"],
    ["Tenant A", "Regulated tenant", "12 nodes · 8 GPU"],
  ],
};

export const HARDWARE = {
  suggestions: [
    { tone: "idle" as Tone, title: "4 GPUs idle for 6 hours", text: "Two workspaces hold H200s but do not use them. Suspending keeps the data.", action: "Apply" },
    { tone: "busy" as Tone, title: "gpu-node-07 reported a hardware fault", text: "The GPU telemetry reported a memory error. The node should be drained.", action: "Send for approval" },
  ],
  stats: [
    ["GPU usage", "68%", "Average, all nodes"],
    ["Allocated GPUs", "42 / 68", "26 GPUs idle"],
    ["GPU memory", "64%", "Average"],
    ["Faulty nodes", "1", "Awaiting drain"],
  ],
  nodes: [
    ["gpu-node-01", "Tenant 0", "8x H200", 86, 74, "ok", "Healthy"],
    ["gpu-node-02", "Tenant 0", "8x H200", 71, 68, "ok", "Healthy"],
    ["gpu-node-03", "Tenant 0", "8x H200", 9, 41, "idle", "Idle"],
    ["gpu-node-05", "Tenant A", "8x H200", 63, 59, "ok", "Healthy"],
    ["gpu-node-07", "Tenant A", "8x H200", 0, 0, "bad", "Error"],
    ["hub-llm-01", "Hub", "4x H200", 54, 81, "ok", "Healthy"],
  ] as [string, string, string, number, number, Tone, string][],
  storage: [
    ["Block storage", 62],
    ["Shared file system", 48],
    ["Object storage", 71],
  ] as [string, number][],
  network: [
    ["GPU to GPU", 38],
    ["Cluster network", 44],
    ["Cross-site, DR", 12],
  ] as [string, number][],
};
