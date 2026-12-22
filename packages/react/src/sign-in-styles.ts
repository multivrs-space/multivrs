// Two classes deep, so an app's own rules for every input or button don't leak in.
export const FORM_CSS = `
:where(.dark, [data-theme="dark"]) .mv-form { color-scheme: dark; }
.mv-form {
  --mv-form-bg: var(--mv-background, light-dark(#ffffff, #18181b));
  --mv-form-fg: var(--mv-text, light-dark(#18181b, #fafafa));
  --mv-form-muted: var(--mv-muted, light-dark(#63636e, #a1a1aa));
  --mv-form-border: var(--mv-border, light-dark(#d9d9de, #3a3a41));
  --mv-form-danger: var(--mv-danger, light-dark(#b42318, #ff9a8f));
  --mv-form-accent: var(--mv-accent, var(--mv-brand, light-dark(#18181b, #fafafa)));
  --mv-form-accent-text: var(--mv-accent-text, var(--mv-brand-text, light-dark(#ffffff, #18181b)));
  --mv-form-radius: var(--mv-radius, 12px);
  box-sizing: border-box; display: grid; gap: 20px; width: 100%; max-width: 400px; margin-inline: auto;
  padding: 32px; border: 1px solid var(--mv-form-border); border-radius: var(--mv-form-radius);
  background: var(--mv-form-bg); color: var(--mv-form-fg);
  font-size: 15px; line-height: 1.5; text-align: start;
}
:where(.mv-form *) { box-sizing: border-box; }
.mv-form .mv-form-head { display: grid; gap: 6px; }
.mv-form .mv-form-logo {
  width: auto; max-width: 160px; height: 36px; margin: 0 0 10px; object-fit: contain;
  object-position: left center;
}
.mv-form .mv-form-title {
  margin: 0; color: inherit; font: inherit; font-size: 22px; font-weight: 600; line-height: 1.25;
  letter-spacing: -0.01em; text-transform: none; text-wrap: balance;
}
.mv-form .mv-form-lede { margin: 0; color: var(--mv-form-muted); font-size: 15px; }
.mv-form .mv-form-lede strong { color: var(--mv-form-fg); font-weight: 500; overflow-wrap: anywhere; }
.mv-form .mv-form-error, .mv-form .mv-form-note {
  margin: 0; padding: 10px 12px; border-radius: calc(var(--mv-form-radius) - 4px); font-size: 14px;
}
.mv-form .mv-form-error {
  background: color-mix(in srgb, var(--mv-form-danger) 10%, transparent); color: var(--mv-form-danger);
}
.mv-form .mv-form-note { background: color-mix(in srgb, currentColor 6%, transparent); }
.mv-form .mv-form-providers { display: grid; gap: 10px; }
.mv-form .mv-form-provider, .mv-form .mv-form-main {
  display: inline-flex; align-items: center; justify-content: center; gap: 10px; width: 100%;
  min-height: 44px; margin: 0; padding: 9px 16px; border: 1px solid transparent;
  border-radius: calc(var(--mv-form-radius) - 4px); font: inherit; font-weight: 500; cursor: pointer;
}
.mv-form .mv-form-provider { border-color: var(--mv-form-border); background: none; color: inherit; }
.mv-form .mv-form-provider:hover { background: color-mix(in srgb, currentColor 5%, transparent); }
.mv-form .mv-form-main { background: var(--mv-form-accent); color: var(--mv-form-accent-text); }
.mv-form .mv-form-main:hover { background: color-mix(in srgb, var(--mv-form-accent) 90%, var(--mv-form-fg)); }
.mv-form button:disabled { opacity: 0.65; cursor: default; }
.mv-form .mv-form-or {
  display: flex; align-items: center; gap: 12px; color: var(--mv-form-muted); font-size: 13px;
}
.mv-form .mv-form-or::before, .mv-form .mv-form-or::after {
  content: ""; flex: 1; height: 1px; background: var(--mv-form-border);
}
.mv-form .mv-form-fields { display: grid; gap: 16px; margin: 0; }
.mv-form .mv-form-field { display: grid; gap: 6px; }
.mv-form .mv-form-label {
  display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
  font-size: 14px; font-weight: 500;
}
.mv-form .mv-form-hint { margin: 0; color: var(--mv-form-muted); font-size: 13px; font-weight: 400; }
.mv-form .mv-form-hint code { overflow-wrap: anywhere; }
.mv-form .mv-form-qr { width: 200px; height: 200px; border-radius: 8px; }
.mv-form .mv-form-codes {
  display: grid; grid-template-columns: 1fr 1fr; gap: 8px 20px; margin: 0; padding: 0;
  list-style: none; font-family: ui-monospace, monospace; font-size: 14px;
}
.mv-form .mv-form-input {
  width: 100%; min-height: 44px; margin: 0; padding: 9px 12px; border: 1px solid var(--mv-form-border);
  border-radius: calc(var(--mv-form-radius) - 4px); background: transparent; color: inherit;
  font: inherit; font-size: 16px; box-shadow: none; appearance: none;
}
.mv-form .mv-form-input:focus-visible {
  outline: 2px solid var(--mv-form-accent); outline-offset: -1px; border-color: transparent;
}
.mv-form .mv-form-main:focus-visible, .mv-form .mv-form-provider:focus-visible, .mv-form .mv-form-link:focus-visible {
  outline: 2px solid var(--mv-form-accent); outline-offset: 2px;
}
.mv-form .mv-form-link {
  display: inline; width: auto; min-height: 0; margin: 0; padding: 0; border: 0; border-radius: 3px;
  background: none; color: inherit; font: inherit; font-size: 14px; font-weight: 500;
  text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 35%, transparent);
  text-underline-offset: 3px; cursor: pointer;
}
.mv-form .mv-form-link:hover { text-decoration-color: currentColor; }
.mv-form .mv-form-links { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px 16px; }
.mv-form .mv-form-center { justify-self: center; }
.mv-form .mv-form-swap { margin: 0; color: var(--mv-form-muted); font-size: 14px; text-align: center; }
.mv-form .mv-form-check { display: flex; align-items: flex-start; gap: 10px; font-size: 14px; }
.mv-form .mv-form-check input {
  flex: none; width: 18px; height: 18px; margin: 2px 0 0; accent-color: var(--mv-form-accent);
}
.mv-form .mv-form-legal { margin: 0; color: var(--mv-form-muted); font-size: 13px; text-align: center; }
.mv-form .mv-form-check a, .mv-form .mv-form-legal a, .mv-form .mv-form-lede a {
  color: var(--mv-form-fg); text-underline-offset: 3px;
}
.mv-form .mv-form-swap .mv-form-link { color: var(--mv-form-fg); }
.mv-form .mv-form-foot {
  display: flex; align-items: center; justify-content: center; gap: 10px; padding-top: 16px;
  border-top: 1px solid var(--mv-form-border); color: var(--mv-form-muted); font-size: 13px;
}
.mv-form .mv-form-dev { color: light-dark(#9a5b00, #f5b74e); font-weight: 500; }
.mv-form .mv-form-wait { display: grid; gap: 16px; }
.mv-form .mv-form-wait span {
  height: 44px; border-radius: calc(var(--mv-form-radius) - 4px);
  background: color-mix(in srgb, currentColor 7%, transparent);
}
@media (max-width: 440px) { .mv-form { padding: 24px 20px; } }
`;
