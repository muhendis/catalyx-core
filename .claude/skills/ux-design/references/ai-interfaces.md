# AI / LLM / agent interfaces

AI systems are non-deterministic, sometimes wrong and have variable latency. Design for three goals: **fast** (perceived speed), **trustworthy** (transparency, sources), **controllable** (edit, stop, undo).

## Choose the right surface
- Do not default to a chat box. Ask: is the task conversational, or would an inline action, a button, a form or an autocomplete do it better?
- Embed AI where the work already happens (summarize button on a document, suggested fix next to an error).
- Use chat for open-ended, multi-turn exploration.

## Starting state
- Empty chat is a blank page problem. Show 3–4 concrete example prompts that reflect real capabilities.
- State scope and limits in one line ("Answers from the internal platform docs. Does not see production data.").

## Latency and streaming
- Measure time to first token (TTFT) and time to useful content, not only total time.
- Stream long outputs. Short, structured outputs (labels, classifications, validations) can use plain request/response.
- Show status for non-text work: "Searching docs…", "Calling Agent Registry…", "Running query…". Name the real step.
- Always offer **Stop** while generating. Keep the partial output.
- Do not auto-scroll if the user has scrolled up to read; show a "Jump to latest" control.
- Avoid layout jumps when markdown, tables or code blocks finish rendering.

## Trust and transparency
- Cite sources with links next to the claims they support.
- Show what the agent did (tools called, files read, actions taken) in a collapsible trace.
- Mark uncertainty honestly. Do not decorate AI output as "magic".
- Highlight what changed when AI edits existing content (diff view).

## Control
- Edit the prompt and regenerate. Keep previous versions reachable.
- Copy, retry and feedback (thumbs up/down with optional reason) on each response.
- **Agents taking actions:** preview the action and its effect before execution for anything that writes, sends, spends or deletes. Use explicit approval for irreversible steps. Provide an activity log and undo where possible.
- Let users set autonomy level (suggest only / ask before acting / act automatically) for agentic features.

## Errors and failure modes
- Model/provider down: say so, keep the user's message, offer retry.
- Rate limit or quota: say when they can retry.
- Refusal or out-of-scope: explain the limit and suggest what the assistant can do.
- Long context or file too big: state the limit before upload.

## Accessibility
- Streaming text must not flood screen readers: announce when a response starts and when it completes (`aria-live="polite"`, `aria-busy` during generation).
- Full keyboard: Enter to send, Shift+Enter for newline, Esc to stop, focus returns to the input.
