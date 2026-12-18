// Home and Chats: where a developer asks for work. Preview: sample conversations, nothing is sent anywhere.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Logo, AlertIcon, ArrowRightIcon, BoxIcon, ChartIcon, CheckIcon, GitBranchIcon, LayersIcon, MergeIcon, NotebookIcon, PlusIcon, SendIcon, WindowIcon } from "../icons";
import { PreviewButton, PreviewNote, StateDot, StatePill } from "../ui";
import { CHATS, PREVIEW_REPLY, QUICK_ACTIONS, type CardKind, type Chat, type Message, type ResultCard, type Stage } from "./data";

const QUICK_ICONS = [<NotebookIcon key="w" />, <BoxIcon key="m" />, <WindowIcon key="a" />, <ChartIcon key="g" />];

export function Home(props: {
  greeting: string;
  canApprove: boolean;
  focusKey: number;
  onStart: (text: string) => void;
  onApprovals: () => void;
  /** The latest chats, newest first; a row opens its chat. */
  chats: Chat[];
  onOpenChat: (id: string) => void;
  /** Live parts (home-glance.tsx): the person's notebooks under the task box, the platform tiles in the side
   *  column. The rest of Home is a preview. */
  notebooks?: ReactNode;
  children?: ReactNode;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (props.focusKey) input.current?.focus();
  }, [props.focusKey]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) props.onStart(text.trim());
  };
  const prefill = (prompt: string) => {
    setText(prompt);
    const el = input.current;
    if (el) {
      el.focus();
      requestAnimationFrame(() => el.setSelectionRange(prompt.length, prompt.length));
    }
  };

  return (
    <section className="home" data-testid="home">
      <div className="home-main">
        <div className="home-head">
          <p className="home-hello">{props.greeting}</p>
          <h1>What shall we get done today?</h1>
        </div>

        <form className="composer" onSubmit={submit}>
          <textarea
            ref={input}
            rows={3}
            value={text}
            data-testid="home-composer"
            aria-label="Tell Catalyx what you want to do"
            placeholder="Tell Catalyx what you want to do: open a workspace, publish a model, ship to prod…"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) submit(e);
            }}
          />
          <div className="composer-bar">
            <span className="muted small">
              <kbd>Enter</kbd> to start, <kbd>Shift</kbd> <kbd>Enter</kbd> for a new line
            </span>
            <button className="btn btn-primary btn-sm" data-testid="home-start" disabled={!text.trim()}>
              Start
              <ArrowRightIcon width={14} height={14} />
            </button>
          </div>
        </form>

        <div className="quick-row" role="group" aria-label="Suggestions">
          {QUICK_ACTIONS.map((q, i) => (
            <button key={q.title} type="button" className="quick" title={q.sub} onClick={() => prefill(q.prompt)}>
              {QUICK_ICONS[i]}
              {q.title}
            </button>
          ))}
        </div>
        <PreviewNote>Starting a task opens a sample chat. Chat is not connected yet, so nothing is started.</PreviewNote>

        {props.notebooks}

        {props.chats.length > 0 && (
          <div className="home-block home-recent" data-testid="home-recent">
            <h2 className="home-block-title">Recent chats</h2>
            <ul className="recent">
              {props.chats.slice(0, 4).map((c) => (
                <li key={c.id}>
                  <button type="button" className="recent-item" onClick={() => props.onOpenChat(c.id)} data-testid={`home-chat-${c.id}`}>
                    <span className="recent-title">{c.title}</span>
                    <span className="recent-progress">{c.progress}</span>
                    <StateDot tone={c.tone}>{c.state}</StateDot>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <aside className="home-rail" aria-label="For you">
        <div className="home-block home-waiting">
          <h2 className="home-block-title">Waiting for you</h2>
          <button className="banner banner-busy waiting" onClick={props.onApprovals} data-testid="home-approval-banner">
            <AlertIcon />
            <span className="min0">
              <b>1 change is waiting for approval.</b>{" "}
              {props.canApprove ? "churn-model-v3 to prod, pull request #42." : "churn-model-v3 to prod: you will be told when it is decided."}
            </span>
            <ArrowRightIcon className="waiting-go" width={15} height={15} />
          </button>
        </div>
        {props.children && (
          <div className="home-block home-platform">
            <h2 className="home-block-title">Your platform</h2>
            {props.children}
          </div>
        )}
      </aside>
    </section>
  );
}

/** A chat started from Home in this session: kept in memory only. */
export function draftChat(text: string, id: number): Chat {
  return {
    id: `draft-${id}`,
    title: text.length > 48 ? `${text.slice(0, 47)}…` : text,
    tone: "idle",
    state: "Draft",
    progress: "Draft · preview",
    messages: [
      { from: "user", time: "Now", text },
      { from: "bot", time: "Now", text: PREVIEW_REPLY },
    ],
  };
}

export function Chats(props: {
  drafts: Chat[];
  selected: string;
  /** On a narrow screen one pane shows: the list, or (true) the open conversation with a way back. */
  open: boolean;
  onBack: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onApprovals: () => void;
}) {
  const all = [...props.drafts, ...CHATS];
  const chat = all.find((c) => c.id === props.selected) ?? all[0];
  // Show the latest message: scroll the conversation itself, never the window (on small screens the
  // conversation grows with the page and this does nothing).
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = body.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.id]);

  return (
    <section className="chats" data-testid="chats" data-pane={props.open ? "conv" : "list"}>
      <aside className="chat-list" aria-label="Chats">
        <div className="chat-list-head">
          <h4>Chats</h4>
          <button className="btn btn-ghost btn-sm chat-new" onClick={props.onNew}>
            <PlusIcon width={14} height={14} /> New chat
          </button>
        </div>
        <ul>
          {all.map((c) => (
            <li key={c.id}>
              <button
                className={`chat-item${c.id === chat.id ? " active" : ""}`}
                aria-current={c.id === chat.id ? "true" : undefined}
                onClick={() => props.onSelect(c.id)}
                data-testid={`chat-item-${c.id}`}
              >
                <b title={c.title}>{c.title}</b>
                <time>{c.messages[c.messages.length - 1]?.time}</time>
                <StateDot tone={c.tone}>{c.state}</StateDot>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <div className="conv" data-testid="conversation">
        <header className="conv-head">
          <button type="button" className="btn btn-quiet btn-sm conv-back" onClick={props.onBack} data-testid="conv-back">
            <ArrowRightIcon className="flip" width={14} height={14} /> Chats
          </button>
          <div className="min0">
            <h1>{chat.title}</h1>
            {chat.stages ? (
              <Stages stages={chat.stages} />
            ) : (
              <p className="muted small">{chat.progress}</p>
            )}
          </div>
          <StatePill tone={chat.tone}>{chat.state}</StatePill>
        </header>
        <PreviewNote>Sample conversation. Chat is not connected yet, so the agents do not act.</PreviewNote>
        <div className="conv-body" ref={body}>
          {chat.messages.map((m, i) => (
            <MessageView key={i} m={m} onApprovals={props.onApprovals} />
          ))}
        </div>
        <div className="conv-input" aria-disabled="true">
          <span>Reply to Catalyx… (available once chat is connected)</span>
          <span className="chat-send">
            <SendIcon width={15} height={15} />
          </span>
        </div>
      </div>
    </section>
  );
}

function MessageView({ m, onApprovals }: { m: Message; onApprovals: () => void }) {
  if (m.from === "user") {
    return (
      <div className="cm cm-user" data-testid="message-user">
        <p>{m.text}</p>
        <time>{m.time}</time>
      </div>
    );
  }
  return (
    <div className="cm cm-bot" data-testid="message-bot">
      <span className="msg-avatar">
        <Logo size={24} />
      </span>
      <div className="cm-content">
        <p>{m.text}</p>
        {m.card && <ResultCardView card={m.card} onApprovals={onApprovals} />}
        {m.steps && (
          <details className="cm-steps">
            <summary>Agent steps ({m.steps.length})</summary>
            <ol>
              {m.steps.map(([t, s]) => (
                <li key={t}>
                  <CheckIcon width={12} height={12} />
                  <time>{t}</time>
                  {s}
                </li>
              ))}
            </ol>
          </details>
        )}
        <time>{m.time}</time>
      </div>
    </div>
  );
}

const CARD_ICONS: Record<CardKind, ReactNode> = {
  workspace: <NotebookIcon />,
  deploy: <BoxIcon />,
  approval: <MergeIcon />,
  report: <ChartIcon />,
  agent: <LayersIcon />,
};

function ResultCardView({ card, onApprovals }: { card: ResultCard; onApprovals: () => void }) {
  return (
    <div className={`rcard${card.waiting ? " waiting" : ""}`}>
      <div className="rcard-head">
        <span className="kind-icon">{CARD_ICONS[card.kind]}</span>
        <div className="min0">
          <b>{card.title}</b>
          <small>{card.sub}</small>
        </div>
        <StatePill tone={card.tone}>{card.state}</StatePill>
      </div>
      {card.repo && (
        <div className="rcard-repo">
          <GitBranchIcon width={14} height={14} />
          {card.repo.map((r) => (
            <code key={r}>{r}</code>
          ))}
        </div>
      )}
      <div className="rcard-actions">
        {card.approval ? (
          <button className="btn btn-primary btn-sm" onClick={onApprovals}>
            {card.actions[0]} <ArrowRightIcon width={14} height={14} />
          </button>
        ) : (
          // One primary action in a conversation: the approval. A finished result's actions are secondary.
          card.actions.map((a) => (
            <PreviewButton key={a}>
              {a}
            </PreviewButton>
          ))
        )}
      </div>
    </div>
  );
}

/** A task's way to prod as steps: done ones ticked, the current one named with what it waits for. */
export function Stages({ stages }: { stages: Stage[] }) {
  return (
    <ol className="stages" aria-label="Steps">
      {stages.map((s) => (
        <li key={s.label} className={`stage stage-${s.state}`} aria-current={s.state === "now" ? "step" : undefined}>
          {s.state === "done" ? <CheckIcon width={12} height={12} /> : <i aria-hidden="true" />}
          {s.label}
          {s.note && <span className="stage-note">{s.note}</span>}
        </li>
      ))}
    </ol>
  );
}
