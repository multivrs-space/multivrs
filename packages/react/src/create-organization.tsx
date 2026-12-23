"use client";

import { type CSSProperties, useState } from "react";
import { type ScreenAppearance, useLook } from "./appearance";
import { useOrganizations } from "./organizations";
import { useSessionState } from "./provider";
import { Field, Fields } from "./sign-in";
import { FORM_CSS } from "./sign-in-styles";
import { useWords } from "./words";

export interface CreateOrganizationProps {
  /** Where to go once it's made. Default: they stay where they are. */
  redirectTo?: string;
  onCreated?: () => void;
  /** How it looks, on top of what the provider says. */
  appearance?: ScreenAppearance;
  className?: string;
  style?: CSSProperties;
}

/**
 * A form to make an organization, on a page of yours. Whoever makes it is its
 * admin. Takes the same CSS variables as `<SignIn />`.
 */
export function CreateOrganization({
  redirectTo,
  onCreated,
  appearance,
  className,
  style,
}: CreateOrganizationProps) {
  const { css, dressed, part, root } = useLook("createOrganization", appearance);
  const { isLoaded, isSignedIn, isGuest } = useSessionState();
  const { create, enabled, canCreate, isLoaded: listed } = useOrganizations();
  const t = useWords();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!isLoaded || !isSignedIn || isGuest || !listed) return null;
  return dressed(
    <div {...root("mv-form", className, style)}>
      <style>{css(FORM_CSS)}</style>
      <div {...part("mv-form-head")}>
        <h2 {...part("mv-form-title")}>{t("Create an organization")}</h2>
        <p {...part("mv-form-lede")}>
          {enabled && canCreate
            ? t("Work with other people in one place.")
            : t("You can't create an organization here.")}
        </p>
      </div>
      {error && (
        <div {...part("mv-form-error")} role="alert">
          {error}
        </div>
      )}
      {enabled && canCreate && (
        <Fields
          busy={busy}
          label={t("Create")}
          onSend={async ({ name, image_url }) => {
            if (busy) return;
            setBusy(true);
            setError(null);
            try {
              await create({ name: String(name), imageUrl: String(image_url) || undefined });
              onCreated?.();
              if (redirectTo) window.location.assign(redirectTo);
            } catch (problem) {
              setError(why(problem, t));
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field autoFocus label={t("Name")} maxLength={64} name="name" required />
          <Field label={t("Picture address")} name="image_url" optional type="url" />
        </Fields>
      )}
    </div>,
  );
}

/** What to tell them: Auth's words, or that it couldn't be asked. */
export function why(problem: unknown, t: (english: string) => string): string {
  return (problem as { code?: string }).code && problem instanceof Error
    ? problem.message
    : t("Couldn't reach the server. Check your connection and try again.");
}
