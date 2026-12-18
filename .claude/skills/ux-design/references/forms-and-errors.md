# Forms and errors

## Form structure
- Ask only what you need now. Every optional field is a candidate for removal or later.
- Single column. Order fields the way users think (name → email → password), not the way the database stores them.
- Visible `<label>` above each field. Placeholder text is not a label.
- Mark optional fields ("optional"), not required ones, when most fields are required.
- Group related fields with a heading or `fieldset`/`legend`.
- Match input to data: `type="email"`, `inputmode="numeric"`, `autocomplete` attributes, date pickers only where typing is harder.
- Field width hints the expected length (postcode short, address long).
- Long forms: split into steps with a progress indicator; allow save-and-resume.
- Never clear the user's input on error or reload.

## Inline validation
- Validate a field **after the user leaves it** (on blur), not while they are still typing. Premature errors frustrate users.
- Exception: rules the user must satisfy while typing (password strength, character limit) show live, neutral guidance.
- **Remove the error as soon as the field is corrected** — re-validate on input once a field is in error state.
- Show positive confirmation for fields where success is not obvious (username available, valid IBAN format, password meets rules).
- Still validate on submit. On submit with errors: move focus to the first invalid field (or to an error summary that links to each field).
- Server-side errors: show them next to the right field when possible, not only as a top banner.

## Error message placement and style
- Directly below the field, aligned with the input.
- Icon + text + color. Never color only.
- Link the message to the input with `aria-describedby`; set `aria-invalid="true"`.
- For async errors, announce through a polite live region.

## Error message writing
Formula: **what is wrong + how to fix it**.

| Bad | Good |
|---|---|
| Invalid input. | Enter an email address like name@example.com. |
| Error 422. | This model name is already in use. Choose another name. |
| Something went wrong. | We couldn't save your changes because the connection dropped. Your edits are kept. Try again. |
| Password invalid. | Password needs at least 12 characters. You have 9. |

Rules:
- Plain language. No codes unless the user needs them for support (then add them after the message).
- Do not blame the user ("You entered a wrong…").
- Be specific about limits (max size, allowed formats) **before** the error, as hint text.

## Buttons in forms
- Primary submit button names the outcome ("Create account", "Request access").
- Do not disable the submit button to signal errors — users do not know why it is disabled. Let them submit and show the errors.
- Show loading state on the button itself during submit; prevent double submit.
- After success: confirm what happened and what comes next.
