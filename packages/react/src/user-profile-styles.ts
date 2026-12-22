// On top of the sign-in form's, which it shares its look with.
export const PROFILE_CSS = `
.mv-form.mv-profile { max-width: 640px; gap: 28px; }
.mv-profile .mv-profile-part { display: grid; }
.mv-profile .mv-profile-title {
  margin: 0 0 6px; color: inherit; font: inherit; font-size: 17px; font-weight: 600;
}
.mv-profile .mv-profile-row { border-top: 1px solid var(--mv-form-border); }
.mv-profile .mv-profile-line {
  display: flex; align-items: center; justify-content: space-between; gap: 16px; min-height: 60px;
  padding-block: 10px;
}
.mv-profile .mv-profile-text { min-width: 0; }
.mv-profile .mv-profile-name { font-weight: 500; overflow-wrap: anywhere; }
.mv-profile .mv-profile-detail {
  color: var(--mv-form-muted); font-size: 14px; overflow-wrap: anywhere;
}
.mv-profile .mv-profile-line .mv-form-link { flex: none; }
.mv-profile .mv-profile-body { max-width: 400px; padding: 6px 0 22px; }
.mv-profile .mv-profile-picture { --mv-size: 56px; }
.mv-profile .mv-profile-picture .mv-user-avatar {
  display: inline-grid; place-items: center; overflow: hidden; width: 56px; height: 56px;
  border-radius: 50%; background: var(--mv-form-accent); color: var(--mv-form-accent-text);
  font-size: 22px; font-weight: 600;
}
.mv-profile .mv-profile-picture img { width: 100%; height: 100%; object-fit: cover; }
.mv-profile .mv-profile-all { justify-self: start; margin-top: 12px; }
.mv-profile .mv-profile-qr { width: 200px; height: 200px; border-radius: 8px; }
.mv-profile .mv-form-hint code { overflow-wrap: anywhere; }
.mv-profile .mv-profile-codes {
  display: grid; grid-template-columns: 1fr 1fr; gap: 8px 20px; margin: 0; padding: 0;
  list-style: none; font-family: ui-monospace, monospace; font-size: 14px;
}
`;
