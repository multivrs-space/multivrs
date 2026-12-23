// Two classes deep, so an app's own rules for every input or button don't leak in.
export const FORM_CSS = `
:where(.dark, [data-theme="dark"]) .mv-form { color-scheme: dark; }
.mv-form {
  --mv-form-bg: var(--mv-background, var(--mv-t-background, light-dark(#ffffff, #18181b)));
  --mv-form-fg: var(--mv-text, var(--mv-t-text, light-dark(#18181b, #fafafa)));
  --mv-form-muted: var(--mv-muted, var(--mv-t-muted, light-dark(#63636e, #a1a1aa)));
  --mv-form-border: var(--mv-border, var(--mv-t-border, light-dark(#d9d9de, #3a3a41)));
  --mv-form-danger: var(--mv-danger, var(--mv-t-danger, light-dark(#b42318, #ff9a8f)));
  --mv-form-accent: var(--mv-accent, var(--mv-t-accent, var(--mv-brand, light-dark(#18181b, #fafafa))));
  --mv-form-accent-text: var(--mv-accent-text, var(--mv-t-accent-text, var(--mv-brand-text, light-dark(#ffffff, #18181b))));
  --mv-form-input: var(--mv-input, var(--mv-t-input, transparent));
  --mv-form-radius: var(--mv-radius, var(--mv-t-radius, 12px));
  --mv-form-control: var(--mv-control-radius, var(--mv-t-control-radius, max(0px, var(--mv-form-radius) - 4px)));
  --mv-form-note-radius: min(var(--mv-form-control), 14px);
  --mv-form-size: var(--mv-font-size, 15px);
  --mv-form-gap: var(--mv-spacing, 20px);
  box-sizing: border-box; display: grid; gap: var(--mv-form-gap); width: 100%; max-width: var(--mv-width, 400px); margin-inline: auto;
  padding: calc(var(--mv-form-gap) * 1.6); border: 1px solid var(--mv-form-border); border-radius: var(--mv-form-radius);
  background: var(--mv-form-bg); color: var(--mv-form-fg);
  box-shadow: var(--mv-t-shadow, none);
  font-family: var(--mv-font, inherit); font-size: var(--mv-form-size); line-height: 1.5; text-align: start;
}
:where(.mv-form *) { box-sizing: border-box; }
.mv-form .mv-form-head { display: grid; gap: 6px; }
.mv-form .mv-form-logo {
  width: auto; max-width: 160px; height: 36px; margin: 0 0 10px; object-fit: contain;
  object-position: left center;
}
.mv-form .mv-form-title {
  margin: 0; color: inherit; font: inherit;
  font-family: var(--mv-heading-font, var(--mv-t-heading-font, inherit)); font-size: calc(var(--mv-form-size) + 7px);
  font-weight: var(--mv-t-heading-weight, 600); line-height: 1.25;
  letter-spacing: -0.01em; text-transform: none; text-wrap: balance;
}
.mv-form .mv-form-lede { margin: 0; color: var(--mv-form-muted); font-size: var(--mv-form-size); }
.mv-form .mv-form-lede strong { color: var(--mv-form-fg); font-weight: 500; overflow-wrap: anywhere; }
.mv-form .mv-form-error, .mv-form .mv-form-note {
  margin: 0; padding: 10px 12px; border-radius: var(--mv-form-note-radius); font-size: calc(var(--mv-form-size) - 1px);
}
.mv-form .mv-form-error {
  background: color-mix(in srgb, var(--mv-form-danger) 10%, transparent); color: var(--mv-form-danger);
}
.mv-form .mv-form-note { background: color-mix(in srgb, currentColor 6%, transparent); }
.mv-form .mv-form-providers { display: grid; gap: calc(var(--mv-form-gap) / 2); }
.mv-form .mv-form-provider, .mv-form .mv-form-main {
  display: inline-flex; align-items: center; justify-content: center; gap: 10px; width: 100%;
  min-height: 44px; margin: 0; padding: 9px 16px; border: 1px solid transparent;
  border-radius: var(--mv-form-control); font: inherit; font-weight: 500; cursor: pointer;
}
.mv-form .mv-form-provider { border-color: var(--mv-form-border); background: none; color: inherit; }
.mv-form .mv-form-provider:hover { background: color-mix(in srgb, currentColor 5%, transparent); }
.mv-form .mv-form-main { background: var(--mv-form-accent); color: var(--mv-form-accent-text); }
.mv-form .mv-form-main:hover { background: color-mix(in srgb, var(--mv-form-accent) 90%, var(--mv-form-fg)); }
.mv-form button:disabled { opacity: 0.65; cursor: default; }
.mv-form .mv-form-or {
  display: flex; align-items: center; gap: 12px; color: var(--mv-form-muted); font-size: calc(var(--mv-form-size) - 2px);
}
.mv-form .mv-form-or::before, .mv-form .mv-form-or::after {
  content: ""; flex: 1; height: 1px; background: var(--mv-form-border);
}
.mv-form .mv-form-fields { display: grid; gap: calc(var(--mv-form-gap) * 0.8); margin: 0; }
.mv-form .mv-form-field { display: grid; gap: 6px; }
.mv-form .mv-form-label {
  display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
  font-size: calc(var(--mv-form-size) - 1px); font-weight: 500;
}
.mv-form .mv-form-hint { margin: 0; color: var(--mv-form-muted); font-size: calc(var(--mv-form-size) - 2px); font-weight: 400; }
.mv-form .mv-form-hint code { overflow-wrap: anywhere; }
.mv-form .mv-form-qr { width: 200px; height: 200px; border-radius: 8px; }
.mv-form .mv-form-codes {
  display: grid; grid-template-columns: 1fr 1fr; gap: 8px 20px; margin: 0; padding: 0;
  list-style: none; font-family: ui-monospace, monospace; font-size: calc(var(--mv-form-size) - 1px);
}
.mv-form .mv-form-input {
  width: 100%; min-height: 44px; margin: 0; padding: 9px 12px; border: 1px solid var(--mv-form-border);
  border-radius: var(--mv-form-control); background: var(--mv-form-input); color: inherit;
  font: inherit; font-size: max(16px, var(--mv-form-size)); box-shadow: none; appearance: none;
}
.mv-form .mv-form-input:focus-visible {
  outline: 2px solid var(--mv-form-accent); outline-offset: -1px; border-color: transparent;
}
.mv-form .mv-form-main:focus-visible, .mv-form .mv-form-provider:focus-visible, .mv-form .mv-form-link:focus-visible {
  outline: 2px solid var(--mv-form-accent); outline-offset: 2px;
}
.mv-form .mv-form-link {
  display: inline; width: auto; min-height: 0; margin: 0; padding: 0; border: 0; border-radius: 3px;
  background: none; color: inherit; font: inherit; font-size: calc(var(--mv-form-size) - 1px); font-weight: 500;
  text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 35%, transparent);
  text-underline-offset: 3px; cursor: pointer;
}
.mv-form .mv-form-link:hover { text-decoration-color: currentColor; }
.mv-form .mv-form-links { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px 16px; }
.mv-form .mv-form-center { justify-self: center; }
.mv-form .mv-form-swap { margin: 0; color: var(--mv-form-muted); font-size: calc(var(--mv-form-size) - 1px); text-align: center; }
.mv-form .mv-form-check { display: flex; align-items: flex-start; gap: 10px; font-size: calc(var(--mv-form-size) - 1px); }
.mv-form .mv-form-check input {
  flex: none; width: 18px; height: 18px; margin: 2px 0 0; accent-color: var(--mv-form-accent);
}
.mv-form .mv-form-legal { margin: 0; color: var(--mv-form-muted); font-size: calc(var(--mv-form-size) - 2px); text-align: center; }
.mv-form .mv-form-check a, .mv-form .mv-form-legal a, .mv-form .mv-form-lede a {
  color: var(--mv-form-fg); text-underline-offset: 3px;
}
.mv-form .mv-form-swap .mv-form-link { color: var(--mv-form-fg); }
.mv-form .mv-form-foot {
  display: flex; align-items: center; justify-content: center; gap: 10px; padding-top: 16px;
  border-top: 1px solid var(--mv-form-border); color: var(--mv-form-muted); font-size: calc(var(--mv-form-size) - 2px);
}
.mv-form .mv-form-dev { color: light-dark(#9a5b00, #f5b74e); font-weight: 500; }
.mv-form .mv-form-wait { display: grid; gap: 16px; }
.mv-form .mv-form-wait span {
  height: 44px; border-radius: var(--mv-form-control);
  background: color-mix(in srgb, currentColor 7%, transparent);
}
.mv-form .mv-form-provider-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mv-form .mv-form-provider-icon { display: inline-flex; flex: none; }
.mv-form.mv-raised { border-color: transparent; box-shadow: 0 1px 2px rgb(0 0 0 / 0.06), 0 24px 56px -20px rgb(0 0 0 / 0.28); }
.mv-form.mv-bare { padding: 0; border: 0; border-radius: 0; background: none; box-shadow: none; }
.mv-form.mv-middle .mv-form-head { justify-items: center; text-align: center; }
.mv-form.mv-middle .mv-form-logo { object-position: center; }
.mv-form.mv-columns .mv-form-providers { grid-template-columns: 1fr 1fr; }
.mv-form.mv-columns .mv-form-provider:last-child:nth-child(odd) { grid-column: 1 / -1; }
.mv-form.mv-icons .mv-form-providers { grid-template-columns: repeat(auto-fit, minmax(56px, 1fr)); }
.mv-form.mv-icons .mv-form-provider { padding-inline: 0; }
@media (max-width: 440px) { .mv-form:not(.mv-bare) { padding: calc(var(--mv-form-gap) * 1.2) var(--mv-form-gap); } }
`;

// The page around the form, for apps that lay it out with `appearance.page`.
const LIT = "color-mix(in oklab, var(--mv-form-accent) 72%, white)";
const DEEP = "color-mix(in oklab, var(--mv-form-accent) 55%, #050507)";
export const PAGE_CSS = `
.mv-form.mv-page {
  position: relative; isolation: isolate; display: grid; gap: 0; max-width: none; min-height: 100vh;
  min-height: 100dvh; margin: 0; padding: 0; border: 0; border-radius: 0; box-shadow: none;
  background: var(--mv-page, var(--mv-t-page, light-dark(#f6f6f7, #0b0b0d)));
}
.mv-page .mv-page-main {
  display: grid; align-content: center; justify-items: center; min-width: 0; padding: 72px 20px 40px;
}
.mv-page.mv-split { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.mv-page.mv-split.mv-right .mv-page-art { order: 1; }
.mv-page .mv-page-art {
  position: relative; isolation: isolate; display: flex; flex-direction: column;
  justify-content: space-between; gap: 32px; min-width: 0; margin: 12px; padding: 32px;
  overflow: hidden; border-radius: min(var(--mv-form-radius), 24px); color: #ffffff;
}
.mv-page.mv-cover .mv-page-art { position: absolute; inset: 0; z-index: -1; margin: 0; border-radius: 0; }
.mv-page .mv-page-image {
  position: absolute; inset: 0; z-index: -1; width: 100%; max-width: none; height: 100%; margin: 0;
  object-fit: cover;
}
.mv-page .mv-page-drawn {
  background:
    repeating-linear-gradient(90deg, rgb(255 255 255 / 0.09) 0 1px, rgb(255 255 255 / 0.05) 1px, transparent 14px, rgb(0 0 0 / 0.16) 26px),
    radial-gradient(38% 58% at 78% 12%, ${LIT}, transparent 72%),
    radial-gradient(62% 48% at 20% 42%, var(--mv-form-accent), transparent 74%),
    radial-gradient(70% 46% at 92% 74%, ${DEEP}, transparent 76%),
    linear-gradient(200deg, ${DEEP}, #08080a 88%);
}
.mv-page.mv-split .mv-page-art::after {
  content: ""; position: absolute; inset: 0; z-index: -1; pointer-events: none;
  background: linear-gradient(rgb(0 0 0 / 0.34), transparent 24%, transparent 46%, rgb(0 0 0 / 0.68));
}
.mv-page .mv-page-brand { display: flex; align-items: center; min-height: 32px; font-weight: 600; }
.mv-page .mv-page-headline {
  margin: 0; max-width: 16ch; color: inherit; font: inherit;
  font-family: var(--mv-heading-font, var(--mv-t-heading-font, inherit)); font-size: clamp(30px, 3.4vw, 52px);
  font-weight: var(--mv-t-heading-weight, 600); line-height: 1.06; letter-spacing: -0.025em; text-wrap: balance;
}
.mv-page .mv-page-tagline { margin: 14px 0 0; max-width: 44ch; color: rgb(255 255 255 / 0.84); font-size: 16px; }
.mv-page .mv-page-home {
  position: absolute; inset-block-start: 20px; inset-inline-start: 20px; z-index: 1; display: inline-flex;
  align-items: center; gap: 8px; min-height: 36px; padding: 6px 14px; border: 1px solid var(--mv-form-border);
  border-radius: 999px; background: var(--mv-form-bg); color: var(--mv-form-fg);
  font-size: 14px; font-weight: 500; text-decoration: none;
}
.mv-page.mv-split:not(.mv-right) .mv-page-home { inset-inline-start: calc(50% + 20px); }
.mv-page .mv-page-home:hover { background: color-mix(in srgb, var(--mv-form-fg) 6%, var(--mv-form-bg)); }
.mv-page .mv-page-home:focus-visible { outline: 2px solid var(--mv-form-accent); outline-offset: 2px; }
@media (max-width: 860px) {
  .mv-page.mv-split { grid-template-columns: minmax(0, 1fr); }
  .mv-page.mv-split .mv-page-art { display: none; }
  .mv-page.mv-split:not(.mv-right) .mv-page-home { inset-inline-start: 20px; }
}
`;
