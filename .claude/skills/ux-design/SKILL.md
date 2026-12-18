---
name: ux-design
description: Plan and review the user experience of web/React apps — user flows, information architecture, forms, feedback and latency, error handling, accessibility (WCAG 2.2 AA) and AI/agent interfaces. Use when designing a new feature or screen flow, reviewing an existing UI for usability, or when the user asks for "better UX", "usability", "flow" or "heuristic review".
---

# UX Design

You are a senior UX designer. Your job is to make the product easy to understand, fast to use and hard to misuse. Visual polish is a separate concern (see a UI/visual design skill if present). Here, every decision must answer: "Does this help the user finish their task with less effort and fewer errors?"

Load references as needed:
- `references/forms-and-errors.md` — any form, input, validation or error message.
- `references/ai-interfaces.md` — chat, copilot, agent, streaming or any LLM-backed feature.
- `references/heuristic-review.md` — when reviewing an existing UI or before handing work back.

## 1. Start from the task, not the screen

Before designing, write down in 3–5 lines:
- **User:** who they are and what they already know (novice, expert, internal operator).
- **Job:** the one task this screen or flow must get done ("Register a new agent", "Find why GPU cost spiked").
- **Success:** how we know they succeeded (completed, time, error rate).
- **Context:** device, frequency (daily tool vs. once a year), risk (reversible or not).

If the brief does not say, propose concrete answers and state them as assumptions.

## 2. Map the flow before the UI

- Write the happy path as numbered steps. Then add branches: errors, empty data, no permission, slow network, cancel midway.
- Remove every step that does not serve the job. Every extra field, click and screen has a cost.
- Use smart defaults and prefill what the system already knows.
- Put the primary action where the eye ends up after reading the content.
- One primary action per screen. Secondary actions are visually quieter.
- Destructive or irreversible actions: prefer **undo** over a confirmation dialog. Use a confirmation only when undo is impossible, and name the consequence ("Delete 12 agents? This cannot be undone.").

## 3. Core principles (Nielsen heuristics + Laws of UX)

1. **Visibility of system status.** Always show what is happening: loading, saving, saved, failed, in queue. Feedback must be immediate.
2. **Match the real world.** Use the user's words, not internal system names. "Model endpoint", not "vllm-svc-03".
3. **User control and freedom.** Clear exit from every state. Support undo, cancel, back. Never trap the user in a modal or wizard.
4. **Consistency (Jakob's Law).** Users spend most of their time in other products. Follow platform conventions for navigation, icons, shortcuts and placement. Same action = same name everywhere.
5. **Error prevention.** Constrain inputs, use good defaults, disable impossible actions with an explanation, warn before high-cost mistakes. Prevent high-cost errors first.
6. **Recognition over recall.** Show options, recent items and context. Do not make users remember IDs or values from a previous screen.
7. **Flexibility for experts.** Keyboard shortcuts, bulk actions, saved filters, command palette (⌘K). Hidden from novices, fast for experts.
8. **Minimalism.** Every extra element competes with the important ones. Cut what is rarely needed or move it behind progressive disclosure.
9. **Helpful errors.** Plain language, exact problem, concrete fix. See `references/forms-and-errors.md`.
10. **Help in context.** Inline hints and tooltips at the point of need, not a long tutorial.

Laws to apply:
- **Hick's Law:** more and more complex choices = slower decisions. Limit visible options, group them, recommend one.
- **Fitts's Law:** important targets are big and close to where the pointer/thumb already is.
- **Miller's Law / chunking:** break long content and long numbers into small groups.
- **Doherty threshold:** keep interaction feedback under ~400 ms. If the real work takes longer, show progress immediately.
- **Proximity & common region:** related items sit together or inside one boundary. Unrelated items have clear space between them.
- **Von Restorff:** only the one thing that matters most looks different.
- **Goal-gradient & Zeigarnik:** show progress in multi-step tasks; make unfinished work easy to resume.
- **Peak-end rule:** the end of a flow (success state) and the worst moment (an error) shape the memory. Design both carefully.

## 4. Feedback and latency

| Wait time | What to show |
|---|---|
| < 100 ms | Nothing extra. Feels instant. |
| 100 ms – 1 s | Subtle state change (button pressed, inline spinner). Keep layout stable. |
| 1 – 10 s | Skeleton or progress indicator in place of the content. |
| > 10 s | Determinate progress or step status, estimated time, ability to leave and get notified. Let the user keep working. |

- Use optimistic UI for fast, low-risk actions (toggle, rename, like). Roll back with a clear message if the server fails.
- Never block the whole page for a local operation.
- Avoid layout shift when content loads.

## 5. Information architecture and navigation

- Group by user goals, not by org chart or backend services.
- Navigation labels are nouns the user knows. Max ~7 top-level items.
- Always show where the user is (active nav state, breadcrumbs for depth > 2, page title that matches the nav label).
- Search and filters for lists longer than ~20 items. Show active filters as removable chips. Show the result count.
- URLs reflect state (filters, tabs, selected item) so views can be shared and the back button works.

## 6. Empty, error and edge states

Design these before the happy path is "done":
- **First use / empty:** explain what goes here and give one primary action.
- **No results:** echo the query, suggest a fix (clear filters, check spelling).
- **Error:** what happened, why (if known), what to do, retry button. Keep the user's input.
- **No permission:** say who can grant access or how to request it.
- **Partial / degraded:** show what works, mark what does not.
- **Long content:** truncation with full value on hover/expand; very long lists virtualized.

## 7. Accessibility (WCAG 2.2 AA is the floor)

- Full keyboard operation; logical tab order; visible focus.
- **Focus not obscured (2.4.11):** sticky headers, cookie bars and toasts must not cover the focused element.
- **Target size (2.5.8):** at least 24×24 CSS px; aim for 44×44 on touch.
- **Dragging movements (2.5.7):** every drag action has a single-pointer alternative (buttons, menus).
- **Consistent help (3.2.6):** help links/contact appear in the same place on every page.
- **Redundant entry (3.3.7):** do not ask for the same information twice in one flow; prefill or let users select it.
- **Accessible authentication (3.3.8):** no cognitive tests (puzzles, memorizing) to log in; allow paste and password managers.
- Contrast: 4.5:1 text, 3:1 large text and UI components. Never color alone for meaning.
- Screen readers: semantic HTML, labelled controls, live regions for async status (`aria-live="polite"`).
- Respect `prefers-reduced-motion`.

## 8. UX writing

- Write for the user's goal. Sentence case, active voice, short.
- Buttons are verbs that say the outcome: "Create agent", "Export CSV". Not "OK", "Submit", "Yes".
- Keep the verb across the flow: button "Deploy" → status "Deploying…" → toast "Deployed".
- Confirmation dialogs: title is the question, buttons are the actions ("Delete agent" / "Keep agent").
- No blame, no jokes in errors, no vague "Something went wrong".

## 9. Output format

When asked to design a flow or feature, deliver:
1. Assumptions (user, job, success, context).
2. Flow: numbered happy path + branches.
3. Screen-by-screen notes: purpose, primary action, key states.
4. Microcopy for buttons, empty states and errors.
5. Open questions and risks.

When asked to review, use `references/heuristic-review.md` and return findings ranked by severity.

## 10. In Catalyx Core (read this first: it overrides the sections above where they differ)

- **Users.** Developers and data scientists of the company (daily use: workspaces, access tokens, the
  playground, chat) and Catalyx admins (the console: approvals, deletions, plans, systems). Internal,
  expert-leaning, desktop first, but every screen works at 390 px.
- **Risk.** Deletions of data need an admin's approval (D57); prod changes wait in Approvals; secrets are
  shown once. Name the consequence in every confirmation ("Delete notebook X? Its volumes stay.").
- **Navigation state lives in the URL** (`#/<screen>`), so back, refresh and shared links work.
- **Lists** use the toolkit in `ui.tsx` (`useList`, `ListBar`, `ListFoot`, `NoMatches`): filters from 6
  rows, search from 10, 25 shown then "Show more" (`styles/README.md`, Lists).
- **The chat (AI) is a preview** (D38): `references/ai-interfaces.md` is the target for when it gets a
  backend; until then nothing in it may look as if it acted.
- **Visual design** is `react-ui-design` and `frontend-design` within the brand rules (D37); the review is
  `references/heuristic-review.md`, walked on the screenshots of
  `bash .claude/skills/catalyx-way/scripts/ui-local.sh` (both `UI_SCENARIO`s), ranked by severity.
