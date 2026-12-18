# Heuristic review procedure

Use this to review an existing UI (screenshots, running app or code) or to self-check your own work.

## Steps
1. Restate the user, the main job and the success criteria.
2. Walk the main task end to end as a first-time user. Then walk it as an expert.
3. Walk the branches: empty data, invalid input, slow network, server error, no permission, cancel midway, back button, refresh.
4. Check keyboard-only and at 375px width.
5. Record each problem against the heuristics and checks below.

## Checks
- **Status:** Does every action give feedback within ~400 ms? Is long work shown with progress?
- **Language:** Any internal jargon, IDs or system names visible to users?
- **Control:** Can the user cancel, undo, go back from every state?
- **Consistency:** Same action, same name and place everywhere? Platform conventions followed?
- **Error prevention:** Risky actions guarded? Good defaults? Impossible actions explained?
- **Recall:** Does the user need to remember something from another screen?
- **Efficiency:** Shortcuts, bulk actions, saved views for frequent tasks?
- **Minimalism:** Anything on screen that does not help the current task?
- **Errors:** Every message says what happened and how to fix it? Input preserved?
- **Help:** Hints at the point of need? Help in a consistent place?
- **Accessibility (WCAG 2.2 AA):** focus visible and not obscured, target size ≥ 24px, drag alternatives, contrast, labels, no redundant entry, accessible login.
- **States:** empty, loading, error, partial, success all designed?

## Severity scale
| Score | Meaning |
|---|---|
| 4 – Critical | Blocks the task or causes data loss / wrong irreversible action. Fix before release. |
| 3 – Major | Causes frequent errors or big delays. Fix soon. |
| 2 – Minor | Slows users or causes confusion they recover from. |
| 1 – Cosmetic | Polish only. |

Rate by frequency × impact × persistence (does it happen once or every time?).

## Output format
For each finding:
- **Where:** screen / component.
- **Problem:** what the user experiences.
- **Heuristic / law / WCAG criterion** violated.
- **Severity:** 1–4.
- **Fix:** concrete change, including microcopy if relevant.

Sort findings by severity, highest first. End with the top 3 changes that give the most improvement for the least effort.
