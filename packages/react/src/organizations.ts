"use client";

import { useCallback, useEffect, useState } from "react";
import { useMultivrs, useSessionState } from "./provider";
import type { SessionSource } from "./session";

/** One of theirs, and their place in it. */
export interface MyOrganization {
  id: string;
  slug: string;
  name: string;
  imageUrl: string | null;
  publicMetadata: Record<string, unknown>;
  role: string;
  permissions: string[];
  /** The short names of the teams they're in. */
  teams: string[];
}

/** One they can join because of their email address. */
export interface OrganizationSuggestion {
  organizationId: string;
  organizationName: string;
  organizationImageUrl: string | null;
}

export interface MyInvitation {
  id: string;
  organizationId: string;
  organizationName: string;
  organizationImageUrl: string | null;
  role: string;
}

export interface UseOrganizations {
  isLoaded: boolean;
  /** Whether your Auth app has organizations on. */
  enabled: boolean;
  /** The one they're working in, or null. */
  active: MyOrganization | null;
  organizations: MyOrganization[];
  /** Waiting for their answer. */
  invitations: MyInvitation[];
  /** They can join these because of their email address. */
  suggestions: OrganizationSuggestion[];
  canCreate: boolean;
  /** Work in another one, or in none with null. */
  switchTo(id: string | null): Promise<void>;
  /** Make one, with them as its admin, and start working in it. */
  create(details: { name: string; slug?: string; imageUrl?: string }): Promise<void>;
  /** Join, and start working in it. */
  accept(invitationId: string): Promise<void>;
  decline(invitationId: string): Promise<void>;
  /** Join one of the `suggestions`, and start working in it. */
  join(organizationId: string): Promise<void>;
  reload(): Promise<void>;
}

interface Told {
  id: string;
  slug: string;
  name: string;
  image_url: string | null;
  public_metadata: Record<string, unknown>;
  role: string;
  permissions: string[];
  teams?: string[];
}

interface Listed {
  enabled: boolean;
  data: Told[];
  invitations?: {
    id: string;
    organization_id: string;
    organization_name: string;
    organization_image_url: string | null;
    role: string;
  }[];
  suggestions?: {
    organization_id: string;
    organization_name: string;
    organization_image_url: string | null;
  }[];
  can_create?: boolean;
}

/** Says one changed, so every list on the page asks again. */
const CHANGED = "multivrs:organizations";
export const organizationsChanged = () => window.dispatchEvent(new Event(CHANGED));

/** The organizations they're in, and moving between them. */
export function useOrganizations(): UseOrganizations {
  const { source } = useMultivrs();
  const { userId, isGuest, organization } = useSessionState();
  const [listed, setListed] = useState<Listed | null>(null);
  const activeId = organization?.id;
  const load = useCallback(
    async () => setListed(await source.account<Listed>("/organizations")),
    [source],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a switch elsewhere is worth asking for
  useEffect(() => {
    if (!userId || isGuest) return setListed(null);
    const ask = () => void load().catch(() => undefined);
    ask();
    window.addEventListener(CHANGED, ask);
    return () => window.removeEventListener(CHANGED, ask);
  }, [load, userId, isGuest, activeId]);
  const change = useCallback(
    async (path: string, body: Record<string, unknown>, moves = true) => {
      await source.account(path, body);
      if (moves) await source.update();
      organizationsChanged();
    },
    [source],
  );
  const organizations = (listed?.data ?? []).map((one) => ({
    id: one.id,
    slug: one.slug,
    name: one.name,
    imageUrl: one.image_url,
    publicMetadata: one.public_metadata,
    role: one.role,
    permissions: one.permissions,
    teams: one.teams ?? [],
  }));
  return {
    isLoaded: !!listed,
    enabled: listed?.enabled ?? false,
    active: organizations.find((one) => one.id === activeId) ?? null,
    organizations,
    invitations: (listed?.invitations ?? []).map((one) => ({
      id: one.id,
      organizationId: one.organization_id,
      organizationName: one.organization_name,
      organizationImageUrl: one.organization_image_url,
      role: one.role,
    })),
    suggestions: (listed?.suggestions ?? []).map((one) => ({
      organizationId: one.organization_id,
      organizationName: one.organization_name,
      organizationImageUrl: one.organization_image_url,
    })),
    canCreate: listed?.can_create ?? false,
    switchTo: (id) => change("/organizations/switch", { organization_id: id }),
    create: ({ name, slug, imageUrl }) =>
      change("/organizations", { name, slug, image_url: imageUrl }),
    accept: (id) => change("/organizations/answer", { invitation_id: id, accept: true }),
    decline: (id) => change("/organizations/answer", { invitation_id: id, accept: false }, false),
    join: (id) => change(`/organizations/${encodeURIComponent(id)}/join`, {}),
    reload: load,
  };
}

const KEPT = "multivrs:invitation";

/**
 * An emailed invitation opens the app's sign-in or sign-up page with a token
 * in the address. Keep it while they sign in, then join.
 */
export function joinFromLink(source: SessionSource): () => void {
  const found = new URL(window.location.href).searchParams.get("invite");
  try {
    // Only ours: the app may have invitations of its own.
    if (found?.startsWith("oi_")) window.sessionStorage.setItem(KEPT, found);
  } catch {
    return () => undefined;
  }
  const join = () => void joinNow(source);
  join();
  return source.subscribe(join);
}

let joining: Promise<void> | null = null;
/** The one signed in when an invitation turned out to be someone else's. */
let notFor: string | null = null;

/** They'd rather stay who they are. */
export function forgetInvitation() {
  try {
    window.sessionStorage.removeItem(KEPT);
  } catch {
    // Nothing was kept.
  }
}

/**
 * Join what the kept invitation is for, if they're signed in. A page about to
 * move on waits for this, so the next one already has the organization.
 */
export function joinNow(source: SessionSource): Promise<void> {
  const { isSignedIn, isGuest, userId } = source.state();
  let token: string | null = null;
  try {
    token = window.sessionStorage.getItem(KEPT);
  } catch {
    // Storage is blocked, so nothing was kept.
  }
  if (!token || !isSignedIn || isGuest) return joining ?? Promise.resolve();
  const asking = `${userId} ${token}`;
  if (notFor === asking) return joining ?? Promise.resolve();
  joining ??= (async () => {
    try {
      let theirs = true;
      await source
        .account("/organizations/answer", { token, accept: true })
        .catch((problem: { status?: number; code?: string }) => {
          // Kept, for when the right person signs in here.
          if (problem.code === "invitation_not_yours") {
            theirs = false;
            return;
          }
          // Used or expired: nothing more to do with it.
          if (!problem.status || problem.status >= 500) throw problem;
        });
      if (!theirs) {
        notFor = asking;
        return;
      }
      // Even when it was used: the page may have changed as it was answered.
      await source.update();
      window.sessionStorage.removeItem(KEPT);
      organizationsChanged();
    } catch {
      // Kept, to try on the next page.
    } finally {
      joining = null;
    }
  })();
  return joining;
}
