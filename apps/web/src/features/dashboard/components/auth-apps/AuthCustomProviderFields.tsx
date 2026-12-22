"use client";

import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { Switch } from "@/components/ui/switch";
import type { AuthCustomProvider } from "@/features/dashboard/types/auth-app.types";
import { AuthField } from "./AuthField";

export type CustomProviderDraft = Omit<AuthCustomProvider, "id"> & {
  /** Addresses come from the issuer, or are typed one by one. */
  by: "issuer" | "hand";
};

export function draftOf(provider?: AuthCustomProvider): CustomProviderDraft {
  if (provider) {
    const { id: _, ...rest } = provider;
    return { ...rest, by: rest.issuer ? "issuer" : "hand" };
  }
  return {
    authorize_url: "",
    basic_auth: false,
    by: "issuer",
    icon_url: null,
    issuer: "",
    name: "",
    scopes: "openid email profile",
    token_url: "",
    trust_email: false,
    userinfo_url: "",
  };
}

/** What we need to know about a provider we don't. */
export function AuthCustomProviderFields({
  draft,
  onChange,
}: {
  draft: CustomProviderDraft;
  onChange: (change: Partial<CustomProviderDraft>) => void;
}) {
  return (
    <>
      <AuthField
        id="custom-name"
        label="Name"
        maxLength={40}
        onChange={(name) => onChange({ name })}
        placeholder="Acme ID"
        required
        value={draft.name}
      />
      <SegmentedControl
        aria-label="How to find it"
        onChange={(by) => onChange({ by })}
        options={[
          { label: "OpenID Connect", value: "issuer" },
          { label: "OAuth 2.0", value: "hand" },
        ]}
        value={draft.by}
      />
      {draft.by === "issuer" ? (
        <AuthField
          hint="We read everything else from it when you save."
          id="custom-issuer"
          label="Issuer"
          mono
          onChange={(issuer) => onChange({ issuer })}
          placeholder="https://id.acme.com"
          required
          value={draft.issuer ?? ""}
        />
      ) : (
        <>
          <AuthField
            id="custom-authorize"
            label="Authorization URL"
            mono
            onChange={(authorize_url) => onChange({ authorize_url })}
            required
            value={draft.authorize_url}
          />
          <AuthField
            id="custom-token"
            label="Token URL"
            mono
            onChange={(token_url) => onChange({ token_url })}
            required
            value={draft.token_url}
          />
          <AuthField
            hint="Answers with JSON that has a sub or an id."
            id="custom-userinfo"
            label="User info URL"
            mono
            onChange={(userinfo_url) => onChange({ userinfo_url })}
            required
            value={draft.userinfo_url}
          />
          <Toggle
            checked={draft.basic_auth}
            label="Send the client ID and secret in a header"
            onChange={(basic_auth) => onChange({ basic_auth })}
          />
        </>
      )}
      <AuthField
        id="custom-scopes"
        label="Scopes"
        mono
        onChange={(scopes) => onChange({ scopes })}
        value={draft.scopes}
      />
      <AuthField
        id="custom-icon"
        label="Icon address"
        mono
        onChange={(icon) => onChange({ icon_url: icon || null })}
        optional
        placeholder="https://acme.com/icon.png"
        value={draft.icon_url ?? ""}
      />
      <Toggle
        checked={draft.trust_email}
        hint="Only for one you run yourself. Anyone who can put an address on an account there can then sign in as its owner here. Off, people confirm an address it doesn't mark as verified."
        label="Trust every email address it gives"
        onChange={(trust_email) => onChange({ trust_email })}
      />
    </>
  );
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-xs font-medium">{label}</p>
        {hint ? (
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
            {hint}
          </p>
        ) : null}
      </div>
      <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
