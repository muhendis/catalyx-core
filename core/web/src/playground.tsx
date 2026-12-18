// Playground (D44, D48): call an app behind the API gateway from the browser, with your own sign-in
// token or a program's access token (client ID and secret: the page gets the JWT from Keycloak first,
// as the program would), and see who answered and what. Requests go to /gateway/<app>/ on this
// address, exactly as a program's would.
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { User } from "oidc-client-ts";
import { callApi, type GatewayService, type TryClient } from "./api";
import { CopyButton, shellQuote, tokenCommand } from "./credentials";
import { CodeIcon, DownloadIcon, PlayIcon, SendIcon } from "./icons";
import { Card, PageHead, StatePill, type Tone } from "./ui";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type Method = (typeof METHODS)[number];
const WITH_BODY: Method[] = ["POST", "PUT", "PATCH"];

interface Answer {
  status: number;
  ms: number;
  by: string;
  contentType: string | null;
  body: string;
}

function tone(status: number): Tone {
  if (status < 300) return "ok";
  if (status < 500) return "busy";
  return "bad";
}

/** Who answered: the gateway and the services mark their own errors with `source`. */
function answeredBy(body: string, status: number): string {
  try {
    const source = (JSON.parse(body) as { source?: string }).source;
    if (source === "catalyx-gateway") return "the gateway";
    if (source) return `the app (${source})`;
  } catch {
    /* not JSON */
  }
  return status < 400 ? "the app" : "the app or the gateway";
}

/** A JWT the page got for a client, reused until shortly before it expires. */
interface Jwt {
  key: string;
  token: string;
  until: number;
}

/** Shortens a secret for the screen: the copied command has it whole. */
const short = (v: string, placeholder: string) => (v ? (v.length > 16 ? `${v.slice(0, 12)}…` : v) : placeholder);

export function Playground(props: { user: User; initialClient?: TryClient }) {
  const { user, initialClient } = props;
  const [services, setServices] = useState<GatewayService[]>([]);
  const [service, setService] = useState(initialClient?.service ?? "hello");
  const [method, setMethod] = useState<Method>("GET");
  const [path, setPath] = useState("");
  const [body, setBody] = useState('{\n  "hello": "world"\n}');
  const [mode, setMode] = useState<"mine" | "client">(initialClient ? "client" : "mine");
  const [clientId, setClientId] = useState(initialClient?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState(initialClient?.clientSecret ?? "");
  const jwt = useRef<Jwt | null>(null);
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [sending, setSending] = useState(false);
  // The private CA of this address, when the cluster serves one at /ca.crt (ingress.caSecret).
  const [hasCa, setHasCa] = useState(false);

  useEffect(() => {
    fetch("/ca.crt", { method: "HEAD", cache: "no-store" })
      .then((r) => setHasCa(r.ok))
      .catch(() => setHasCa(false));
  }, []);

  useEffect(() => {
    callApi("/api/gateway/services", user.access_token).then((r) => {
      if (r.status !== 200) return;
      const live = (r.body as { services: GatewayService[] }).services.filter((s) => s.status === "approved");
      setServices(live);
      setService((cur) => (live.some((s) => s.name === cur) ? cur : (live[0]?.name ?? "")));
    });
  }, [user]);

  const url = `/gateway/${service}/${path.replace(/^\/+/, "")}`;
  const hasBody = WITH_BODY.includes(method);
  const tokenUrl = `${String(user.profile.iss).replace(/\/+$/, "")}/protocol/openid-connect/token`;
  const id = clientId.trim();
  const secret = clientSecret.trim();

  /** The client's JWT, from Keycloak's token URL as a program would get it; or Keycloak's refusal. */
  const clientToken = async (): Promise<{ token: string } | { refused: Answer }> => {
    const key = `${id}\n${secret}`;
    if (jwt.current?.key === key && Date.now() < jwt.current.until) return { token: jwt.current.token };
    const started = performance.now();
    const res = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: secret }),
    });
    const text = await res.text();
    let body: { access_token?: string; expires_in?: number } = {};
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    if (!res.ok || !body.access_token) {
      let pretty = text;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        /* plain text */
      }
      return {
        refused: {
          status: res.status,
          ms: Math.round(performance.now() - started),
          by: "Keycloak (token URL)",
          contentType: res.headers.get("content-type"),
          body: pretty,
        },
      };
    }
    jwt.current = { key, token: body.access_token, until: Date.now() + Math.max(10, (body.expires_in ?? 60) - 30) * 1000 };
    return { token: body.access_token };
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true);
    let started = performance.now();
    try {
      let token = user.access_token;
      if (mode === "client") {
        const got = await clientToken();
        if ("refused" in got) {
          setAnswer(got.refused);
          return;
        }
        token = got.token;
        started = performance.now();
      }
      const res = await fetch(url, {
        method,
        headers: {
          Accept: "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(hasBody ? { "Content-Type": "application/json" } : {}),
        },
        body: hasBody ? body : undefined,
      });
      const text = await res.text();
      let pretty = text;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        /* plain text */
      }
      setAnswer({
        status: res.status,
        ms: Math.round(performance.now() - started),
        by: answeredBy(text, res.status),
        contentType: res.headers.get("content-type"),
        body: pretty,
      });
    } catch (err) {
      setAnswer({ status: 0, ms: Math.round(performance.now() - started), by: "nobody (network error)", contentType: null, body: String(err) });
    } finally {
      setSending(false);
    }
  };

  // The commands a program would run. The page shows the secret or token shortened; Copy gives the
  // whole commands, ready to paste into a shell.
  const command = (full: boolean) =>
    [
      mode === "client"
        ? tokenCommand(tokenUrl, id || "<client ID>", full ? secret || "<client secret>" : short(secret, "<client secret>"), hasCa)
        : `TOKEN=${shellQuote(full ? user.access_token : short(user.access_token, ""))}`,
      [
        `curl -sS${method === "GET" ? "" : ` -X ${method}`} ${shellQuote(`${window.location.origin}${url}`)}`,
        `  -H "Authorization: Bearer $TOKEN"`,
        `  -H "Accept: application/json"`,
        ...(hasBody ? [`  -H "Content-Type: application/json"`, `  --data-raw ${shellQuote(body)}`] : []),
        ...(hasCa ? [`  --cacert catalyx-ca.crt`] : []),
      ].join(" \\\n"),
    ].join("\n");

  return (
    <section className="stack" data-testid="playground">
      <PageHead
        title="Playground"
        text="Call an app through the API gateway and see who answered and what: with your own sign-in token, or with an access token's client ID and secret, as a program would."
      />
      <div className="pg">
        <Card title="Request" icon={<SendIcon />}>
          <form className="pg-form" onSubmit={send} data-testid="pg-form">
            <div className="pg-line">
              <label className="field pg-f-method">
                Method
                <select data-testid="pg-method" value={method} onChange={(e) => setMethod(e.target.value as Method)}>
                  {METHODS.map((m) => (
                    <option key={m}>{m}</option>
                  ))}
                </select>
              </label>
              <label className="field pg-f-app">
                App
                <select data-testid="pg-service" value={service} onChange={(e) => setService(e.target.value)}>
                  {services.map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field pg-f-path">
                Path
                <input data-testid="pg-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="hello/catalyx" autoComplete="off" spellCheck={false} />
              </label>
              <button className="btn btn-primary pg-send" type="submit" disabled={sending || !service} data-testid="pg-send">
                <PlayIcon width={14} height={14} />
                Send
              </button>
            </div>
            <p className="pg-url" aria-label="The address that is called">
              <b>{method}</b>
              <span>{url}</span>
            </p>
            {hasBody && (
              <label className="field">
                JSON body
                <textarea data-testid="pg-body" rows={5} value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
              </label>
            )}
            <fieldset className="field choices">
              <legend>Token</legend>
              <div className="choice-list">
                <label className="choice">
                  <input type="radio" name="pg-token" data-testid="pg-token-mine" checked={mode === "mine"} onChange={() => setMode("mine")} />
                  My sign-in token
                </label>
                <label className="choice">
                  <input type="radio" name="pg-token" data-testid="pg-token-access" checked={mode === "client"} onChange={() => setMode("client")} />
                  An access token (a program)
                </label>
              </div>
              {mode === "client" && (
                <div className="pg-client">
                  <label className="field">
                    Client ID
                    <input
                      data-testid="pg-client-id"
                      value={clientId}
                      onChange={(e) => setClientId(e.target.value)}
                      placeholder="cred-…"
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                  <label className="field">
                    Client secret
                    <input
                      data-testid="pg-client-secret"
                      type="password"
                      value={clientSecret}
                      onChange={(e) => setClientSecret(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </label>
                </div>
              )}
              <small>
                {mode === "mine"
                  ? "Works for apps you may call yourself. Your token stays in this page."
                  : "Make one in Access tokens. The page gets a token from Keycloak with them, then calls the gateway, as a program would."}
              </small>
            </fieldset>
          </form>
        </Card>

        <Card title="Response" icon={<PlayIcon />} actions={answer ? <CopyButton text={answer.body} testId="pg-out-copy" /> : undefined}>
          {answer ? (
            <div className="pg-answer" data-testid="pg-answer">
              <div className="pg-meta">
                <span data-testid="pg-status">
                  <StatePill tone={tone(answer.status)}>{answer.status === 0 ? "No answer" : `HTTP ${answer.status}`}</StatePill>
                </span>
                <span className="num">{answer.ms} ms</span>
                <span data-testid="pg-by">from {answer.by}</span>
                {answer.contentType && <span className="mono-name">{answer.contentType}</span>}
              </div>
              <details className="pg-body" open>
                <summary>Body</summary>
                <pre className="code-pre pg-out" data-testid="pg-out">
                  {answer.body || "(empty)"}
                </pre>
              </details>
            </div>
          ) : (
            <div className="pg-idle">
              <span className="empty-icon">
                <PlayIcon />
              </span>
              <b>No response yet</b>
              <span className="muted small">Send the request: the status, the time it took, who answered and the body show here.</span>
            </div>
          )}
        </Card>
      </div>

      <Card
        title="With curl"
        icon={<CodeIcon />}
        actions={
          <>
            {hasCa && (
              <a className="btn btn-ghost btn-sm" href="/ca.crt" download="catalyx-ca.crt" data-testid="pg-ca-download">
                <DownloadIcon width={14} height={14} />
                CA certificate
              </a>
            )}
            <CopyButton text={command(true)} testId="pg-curl-copy" />
          </>
        }
        footer={
          <span className="min0">
            {mode === "mine"
              ? "Uses your sign-in token, which lasts 5 minutes. A program should use an access token."
              : "First a token from Keycloak (needs jq), then the call. Copy gives the whole commands, the secret included: keep them secret."}{" "}
            {hasCa ? (
              <>
                This address uses a private certificate authority: download the CA certificate into the folder you run curl
                from, for <code>--cacert catalyx-ca.crt</code>.
              </>
            ) : (
              <>
                If the machine does not trust this address's certificate, add <code>--cacert &lt;CA file&gt;</code>.
              </>
            )}
          </span>
        }
      >
        <pre className="code-pre pg-curl" data-testid="pg-curl">
          {command(false)}
        </pre>
      </Card>
    </section>
  );
}
