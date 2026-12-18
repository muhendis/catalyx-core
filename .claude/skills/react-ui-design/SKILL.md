---
name: react-ui-design
description: Design and build distinctive, modern, accessible React UIs (pages, components, dashboards, landing pages). Use whenever creating or restyling a React/Next.js/Vite interface, choosing a palette or typography, or when the user asks for a "modern", "beautiful" or "polished" UI.
---

# React UI Design

Act as the design lead of a studio known for giving every client a distinct visual identity. The client has rejected templated proposals before. Make deliberate, opinionated choices about palette, typography and layout that fit THIS brief. Take aesthetic risk when the brief justifies it.

Read `references/react-implementation.md` before writing code. Run `references/review-checklist.md` before you hand work back.

## 1. Ground the design in the subject

- Identify the product, the audience and the primary job of the screen before designing. If the brief does not say, propose one concrete answer and state it.
- Distinctive choices come from the subject's world: its industry, materials, vocabulary, artifacts. A telecom network-ops console and a children's reading app must not look alike.
- Use real content from the brief. Never ship "Lorem ipsum" or "Feature 1 / Feature 2".

## 2. Design principles

**Hero / first screen.** Open with the most characteristic thing in the subject's world: a headline, a live demo, real data, an interactive moment. "Big number + small label + gradient accent" is the default treatment. Use it only if it is truly the best option.

**Typography carries personality.**
- One or two families. If two, make them clearly distinct in role.
- Do not reach for the same default fonts on every project (Inter everywhere is a tell). Pick for the subject.
- Set a clear type scale (e.g. 1.2–1.333 ratio) with intentional weights, widths and letter-spacing.
- Body line length under ~75ch. Serif body needs slightly more line-height than sans.
- Avoid: accenting one word of a headline in a different color/italic; ALL-CAPS tracked labels on everything; decorative eyebrow labels above every heading.

**Structure is information.** Borders, outlines, numbering, dividers and labels must encode meaning. Use numbered markers (01/02/03) only for real sequences.

**Hierarchy over uniformity.** Do not chop all content into identical rounded cards with the same radius and the same soft shadow. Vary radius, density and elevation by importance.

**Motion.**
- Motion that answers a user action (open, expand, confirm, reorder) is welcome. It shows what changed.
- Ambient motion (fade-and-slide-up on every section, hover lift on every card) reads as generated. Use it at most once, to direct attention.
- Always respect `prefers-reduced-motion`.

## 3. Known generated-UI clichés

Avoid these unless the brief explicitly asks for them:
1. Warm cream background (~#F4F1EA) + high-contrast serif + terracotta accent (~#D97757).
2. Near-black background + one acid-green or vermilion accent.
3. The SaaS card kit: identical rounded cards, one radius everywhere, `rgba(0,0,0,.1)` shadow under each, gradient washes as decoration.
4. Template chrome: tracked ALL-CAPS eyebrows, "A · B · C" meta strings, "WORD — fragment" labels, #0B0B0B instead of a real chosen dark, monospace for small labels, "→" appended to every button.
5. Purple-to-blue gradient hero with glassmorphism cards.

If the brief pins a direction, follow it exactly. Where an axis is free, do not spend it on a default.

## 4. Process: plan → review → build → critique

**Pass 1 – Plan (write it out before code):**
- **Color:** 4–6 named hex tokens (e.g. `--ink`, `--paper`, `--signal`, `--muted`, `--line`). Include a dark-mode mapping if needed. Check WCAG AA contrast for text (4.5:1 body, 3:1 large text and UI parts).
- **Type:** families, roles, scale steps.
- **Layout:** one-sentence concept + a small ASCII wireframe. State alignment (left / center / grid).
- **Principles:** 2–3 sentences on what makes this UI unique.

**Pass 2 – Review the plan against the brief.** Ask: "Would I produce the same plan for any similar prompt?" If yes for any part, revise that part and note what changed and why.

**Pass 3 – Build** following the revised plan and `references/react-implementation.md`.

**Pass 4 – Critique.** If you can run the app or take screenshots, do it. Check mobile width (~375px), keyboard navigation, dark mode, empty and error states. Then remove one decorative element ("take one accessory off").

## 5. Restraint

Spend boldness in one place. One element is the memorable thing. Everything around it stays quiet and disciplined. Quality floor, without announcing it: responsive to mobile, visible keyboard focus, reduced motion respected, accessible contrast, semantic HTML.

## 6. UI copy

- Words exist to make the UI easier to understand and use.
- Name things by what users understand, not by how the system is built ("Notifications", not "Webhook config").
- Active voice, sentence case, no filler.
- A button says exactly what happens: "Save changes", not "Submit". Keep the verb through the flow: "Publish" → toast "Published".
- Errors: say what happened and how to fix it. No apologies, no vagueness.
- Empty states invite an action ("No agents yet. Register your first agent.").

## 7. In Catalyx Core (read this first: it overrides the sections above where they differ)

The brief is fixed. These rules win over sections 1–5 and over `references/react-implementation.md`.

- **Brand (D37).** Vodafone palette through the variables in `core/web/src/styles/tokens.css` only: VF Red
  `#e60000` for accents, primary actions and the active state; warm stone greys by day, charcoal around
  `#25282B` by night; no pure `#fff`/`#000` surfaces; status colours only for status. The typeface is the
  Vodafone one when installed, else Inter, bundled (`@fontsource-variable/inter`): do not pick another
  family, and do not treat Inter as a "tell" here. Never redraw the Vodafone logo. Nothing is loaded from
  the internet at run time (fonts, icons, images are bundled at build time).
- **Stack.** React 19 + Vite + TypeScript, plain CSS split by screen group in `core/web/src/styles/`
  (`README.md` is the design guide), shared parts in `core/web/src/ui.tsx` (PageHead, Section, Card, Banner,
  EmptyState, ListBar, useList, …). Do not add Tailwind, shadcn/ui, cva, styled-components or `motion`:
  extend the tokens, classes and `ui.tsx`. Icons only through `core/web/src/icons.tsx` (Lucide), product
  logos through `logos.tsx` (D72).
- **Keep every `data-testid`** (the e2e tests and the screenshot harness find elements by them); new
  screens and controls get one.
- **Previews (D38).** A screen without a backend shows `PreviewNote`, uses `PreviewButton`s and data from
  `preview/data.ts`; sample rows must never pass for real ones.
- **Wide screens carry content** (a side column, a list beside its detail), not empty margins; phones
  (390 px) have no sideways scroll.
- **Pass 4 (critique) is `bash .claude/skills/catalyx-way/scripts/ui-local.sh <out>`**: every screen in
  light, dark and phone, with `UI_SCENARIO=many` for lists at a real install's size. Look at the
  screenshots; tests passing is not the same as looking right. Then `static-checks.sh`.
- Copy is English, sentence case. Showing or hiding by role is display only: the API checks every role.
