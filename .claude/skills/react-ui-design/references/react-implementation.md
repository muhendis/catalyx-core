# React implementation guide

Follow the project's existing stack first. If the project already uses Tailwind, shadcn/ui, MUI, CSS Modules or styled-components, extend it. Do not add a second styling system.

## Default stack (only for new projects)

- React 18+ with TypeScript, Vite or Next.js (App Router).
- Styling: Tailwind CSS v4 with CSS variables as design tokens, or CSS Modules for small projects.
- Primitives: Radix UI / shadcn/ui for accessible behavior (dialog, popover, tabs, menu). Restyle them to the plan. Never ship the stock shadcn look unchanged.
- Icons: lucide-react, one stroke width across the app.
- Motion: `motion` (Framer Motion) only for user-triggered transitions and layout animation.
- Fonts: `@fontsource/*` packages or `next/font`. Self-host. Use `font-display: swap`.

## Design tokens

Put tokens in one place. Components consume tokens, never raw hex values.

```css
/* tokens.css */
:root {
  --color-paper: #f7f8fa;
  --color-ink: #14202b;
  --color-muted: #5b6875;
  --color-line: #d9dee3;
  --color-signal: #e60000;      /* brand / primary action */
  --color-signal-ink: #ffffff;

  --font-display: "Your Display", system-ui, sans-serif;
  --font-body: "Your Body", system-ui, sans-serif;

  --step--1: clamp(0.83rem, 0.8rem + 0.15vw, 0.9rem);
  --step-0:  clamp(1rem, 0.96rem + 0.2vw, 1.1rem);
  --step-1:  clamp(1.25rem, 1.15rem + 0.5vw, 1.5rem);
  --step-2:  clamp(1.56rem, 1.4rem + 0.9vw, 2.1rem);
  --step-3:  clamp(1.95rem, 1.6rem + 1.7vw, 3rem);
  --step-4:  clamp(2.44rem, 1.9rem + 2.8vw, 4.2rem);

  --space-1: 0.25rem; --space-2: 0.5rem; --space-3: 0.75rem;
  --space-4: 1rem;    --space-6: 1.5rem; --space-8: 2rem;
  --space-12: 3rem;   --space-16: 4rem;

  --radius-sm: 4px;  /* inputs, chips */
  --radius-md: 10px; /* panels */
  --radius-lg: 20px; /* hero media only */
}

[data-theme="dark"] {
  --color-paper: #101820;
  --color-ink: #e8edf2;
  --color-muted: #9aa7b3;
  --color-line: #26323d;
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
```

With Tailwind v4, map tokens in `@theme` so classes like `bg-paper text-ink` work.

## Component rules

- Semantic HTML first: `button` for actions, `a` for navigation, `nav`, `main`, `header`, `section` with headings, `table` for tabular data.
- Every interactive element has a visible `:focus-visible` style. Never remove outlines without a replacement.
- Touch targets at least 44×44px.
- Icon-only buttons have `aria-label`.
- Forms: visible `<label>` per input, error text linked with `aria-describedby`, do not rely on color alone.
- Compose with variants (e.g. `cva`) instead of one-off className strings.
- Keep components small. Separate data fetching from presentation.

```tsx
import { cva, type VariantProps } from "class-variance-authority";

const button = cva(
  "inline-flex items-center gap-2 font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50",
  {
    variants: {
      intent: {
        primary: "bg-signal text-signal-ink hover:brightness-95",
        quiet: "text-ink hover:bg-line/50",
      },
      size: { sm: "h-9 px-3 text-sm rounded-sm", md: "h-11 px-4 rounded-sm" },
    },
    defaultVariants: { intent: "primary", size: "md" },
  }
);

type Props = React.ButtonHTMLAttributes<HTMLButtonElement> & VariantProps<typeof button>;

export function Button({ intent, size, className, ...props }: Props) {
  return <button className={button({ intent, size, className })} {...props} />;
}
```

## States

Design every data view in all states: loading, empty, error, partial, success.

- Loading: skeletons that match the final layout. Avoid full-screen spinners.
- Empty: one sentence + one primary action.
- Error: what failed + how to fix + retry action.
- Optimistic updates for fast actions. Confirm with a short toast that reuses the action verb.

## Layout

- Use CSS Grid for page layout, Flexbox for alignment inside components.
- Use container queries (`@container`) for components that live in different widths.
- Content max width ~72ch for reading, wider grids for data.
- Mobile first. Test at 375px, 768px, 1280px, 1600px.

## Motion with `motion`

```tsx
import { AnimatePresence, motion, useReducedMotion } from "motion/react";

export function Expandable({ open, children }: { open: boolean; children: React.ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: reduce ? 0 : 0.2, ease: [0.2, 0, 0, 1] }}
          style={{ overflow: "hidden" }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
```

Durations: 120–200ms for small UI, 250–350ms for panels. Do not animate on page load by default.

## Data-heavy UIs (dashboards, consoles)

- Tabular numbers: `font-variant-numeric: tabular-nums`.
- Right-align numeric columns. Left-align text.
- One accent color for "the thing that needs attention". Status colors (ok/warn/critical) are separate from brand color.
- Prefer dense, scannable tables over card grids for lists of more than ~8 items.
- Charts: label directly on the chart where possible, not only via legend.

## Performance

- Lazy-load routes and heavy components (`React.lazy`, dynamic import).
- Images: explicit `width`/`height`, modern formats, `loading="lazy"` below the fold.
- Limit font files: 2 families, only the weights you use.
