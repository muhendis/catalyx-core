// Playground (D44): call an app behind the API gateway from the browser, with your own sign-in token
// or an access token, and see who answered and what. Requests go to /gateway/<app>/ on this address,
// exactly as a program's would.
import { useEffect, useState, type FormEvent } from "react";
import type { User } from "oidc-client-ts";
import { callApi, type GatewayService } from "./api";
import { CopyButton } from "./credentials";
import { DownloadIcon, PlayIcon } from "./icons";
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

/** A POSIX shell single-quoted string: safe for any text, quotes included. */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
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

export function Playground(props: { user: User; initialToken?: string; initialService?: string }) {
  const { user } = props;
  const [services, setServices] = useState<GatewayService[]>([]);
  const [service, setService] = useState(props.initialService ?? "hello");
  const [method, setMethod] = useState<Method>("GET");
  const [path, setPath] = useState("");
  const [body, setBody] = useState('{\n  "hello": "world"\n}');
  const [mode, setMode] = useState<"mine" | "access">(props.initialToken ? "access" : "mine");
  const [accessToken, setAccessToken] = useState(props.initialToken ?? "");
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
  const token = mode === "mine" ? user.access_token : accessToken.trim();
  const hasBody = WITH_BODY.includes(method);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    setSending(true);
    const started = performance.now();
    try {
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

  // The command a program would run. The page shows the token shortened; Copy gives the whole command,
  // token included, ready to paste into a shell.
  const command = (tok: string) =>
    [
      `TOKEN=${shellQuote(tok)}`,
      [
        `curl -sS${method === "GET" ? "" : ` -X ${method}`} ${shellQuote(`${window.location.origin}${url}`)}`,
        `  -H "Authorization: Bearer $TOKEN"`,
        `  -H "Accept: application/json"`,
        ...(hasBody ? [`  -H "Content-Type: application/json"`, `  --data-raw ${shellQuote(body)}`] : []),
        ...(hasCa ? [`  --cacert catalyx-ca.crt`] : []),
      ].join(" \\\n"),
    ].join("\n");
  const shownToken = token ? (token.length > 16 ? `${token.slice(0, 12)}…` : token) : "<your access token>";
  const fullToken = token || "<your access token>";

  return (
    <section className="stack" data-testid="playground">
      <PageHead
        title="Playground"
        text="Call an app through the API gateway and see the answer. Try hello, the sample app every developer may call, with your own sign-in token, or paste an access token to see what a program would get."
      />
      <Card title="Request" icon={<PlayIcon />}>
        <form className="form-grid" onSubmit={send} data-testid="pg-form">
          <label className="field">
            App
            <select data-testid="pg-service" value={service} onChange={(e) => setService(e.target.value)}>
              {services.map((s) => (
                <option key={s.name} value={s.name}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Method
            <select data-testid="pg-method" value={method} onChange={(e) => setMethod(e.target.value as Method)}>
              {METHODS.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <label className="field">
            Path
            <input data-testid="pg-path" value={path} onChange={(e) => setPath(e.target.value)} placeholder="hello/catalyx" autoComplete="off" />
            <small className="mono-name">{url}</small>
          </label>
          {hasBody && (
            <label className="field span-all">
              JSON body
              <textarea data-testid="pg-body" rows={4} value={body} onChange={(e) => setBody(e.target.value)} spellCheck={false} />
            </label>
          )}
          <fieldset className="field span-all choices">
            <legend>Token</legend>
            <div className="choice-list">
              <label className="choice">
                <input type="radio" name="pg-token" data-testid="pg-token-mine" checked={mode === "mine"} onChange={() => setMode("mine")} />
                My sign-in token
              </label>
              <label className="choice">
                <input type="radio" name="pg-token" data-testid="pg-token-access" checked={mode === "access"} onChange={() => setMode("access")} />
                An access token
              </label>
            </div>
            {mode === "access" && (
              <input
                data-testid="pg-access-token"
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
                placeholder="cxt_…"
                autoComplete="off"
                spellCheck={false}
              />
            )}
            <small>
              {mode === "mine"
                ? "Works for apps you may call yourself. Your token stays in this page."
                : "Make one in Access tokens. It is sent only to the gateway, from this page."}
            </small>
          </fieldset>
          <div className="form-actions span-all">
            <button className="btn btn-primary" type="submit" disabled={sending || !service} data-testid="pg-send">
              <PlayIcon width={14} height={14} />
              Send
            </button>
          </div>
        </form>
      </Card>

      {answer && (
        <Card title="Answer" icon={<PlayIcon />}>
          <div className="stack" data-testid="pg-answer">
            <div className="pg-meta">
              <span data-testid="pg-status">
                <StatePill tone={tone(answer.status)}>{answer.status === 0 ? "No answer" : `HTTP ${answer.status}`}</StatePill>
              </span>
              <span className="muted">{answer.ms} ms</span>
              <span className="muted" data-testid="pg-by">
                from {answer.by}
              </span>
              {answer.contentType && <span className="muted mono-name">{answer.contentType}</span>}
            </div>
            <pre className="snippet pg-out" data-testid="pg-out">
              {answer.body || "(empty)"}
            </pre>
          </div>
        </Card>
      )}

      <Card title="The same with curl" icon={<PlayIcon />}>
        <div className="stack">
          <div className="secret-head">
            <small>
              {mode === "mine"
                ? "Uses your sign-in token, which lasts 5 minutes. A program should use an access token."
                : "Copy gives the whole command, the token included. Keep it as secret as the token."}
            </small>
            <div className="row-actions">
              {hasCa && (
                <a className="btn btn-ghost btn-sm" href="/ca.crt" download="catalyx-ca.crt" data-testid="pg-ca-download">
                  <DownloadIcon width={14} height={14} />
                  CA certificate
                </a>
              )}
              <CopyButton text={command(fullToken)} testId="pg-curl-copy" />
            </div>
          </div>
          <pre className="snippet pg-curl" data-testid="pg-curl">
            {command(shownToken)}
          </pre>
          <small className="muted">
            {hasCa ? (
              <>
                This address uses a private certificate authority: download the CA certificate into the folder you
                run curl from, for <code>--cacert catalyx-ca.crt</code>.
              </>
            ) : (
              <>
                If the machine does not trust this address's certificate, add <code>--cacert &lt;CA file&gt;</code>.
              </>
            )}
          </small>
        </div>
      </Card>
    </section>
  );
}
