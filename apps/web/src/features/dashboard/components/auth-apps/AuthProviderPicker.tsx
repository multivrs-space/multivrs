"use client";

import { useState } from "react";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import { LivePlugZap, LiveUsersRound } from "@/components/icons/animated";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { AuthProviderSetup } from "@/features/dashboard/types/auth-app.types";
import { AuthProviderMark } from "./AuthProviderMark";

const TILE =
  "flex min-w-0 items-center gap-2.5 rounded-control border border-hairline bg-foreground/[0.02] px-3 py-2.5 text-left text-[13px] font-medium outline-none hover:border-hairline-strong hover:bg-foreground/[0.05] focus-visible:ring-2 focus-visible:ring-ring/50";

/** Choose another provider to set up, or describe one. */
export function AuthProviderPicker({
  providers,
  onPick,
  onClose,
}: {
  /** The ones not added yet. */
  providers: AuthProviderSetup[];
  onPick: (provider: AuthProviderSetup | "custom") => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const found = providers.filter(({ label }) =>
    label.toLowerCase().includes(wanted),
  );
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent className={DASH_DIALOG}>
        <div className="grid min-w-0 gap-5">
          <DashDialogHeader
            description="People sign in with an account they already have there."
            icon={LiveUsersRound}
            title="Add a provider"
          />
          <Input
            aria-label="Search providers"
            autoComplete="off"
            className={DASH_FIELD}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search providers"
            spellCheck={false}
            value={query}
          />
          <div className="-mx-1 max-h-[min(22rem,50vh)] overflow-y-auto px-1 py-0.5">
            {found.length ? (
              <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {found.map((provider) => (
                  <li className="grid" key={provider.id}>
                    <button
                      className={TILE}
                      onClick={() => onPick(provider)}
                      type="button"
                    >
                      <AuthProviderMark provider={provider} />
                      <span className="truncate">{provider.label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-muted-foreground">
                Nothing called “{query.trim()}”. Connect it yourself below if it
                supports OAuth 2.0 or OpenID Connect.
              </p>
            )}
          </div>
          <button
            className={TILE}
            onClick={() => onPick("custom")}
            type="button"
          >
            <LivePlugZap className="size-4 shrink-0" />
            <span className="min-w-0">
              Another provider
              <span className="block text-[12px] font-normal text-muted-foreground">
                Anything that speaks OpenID Connect or OAuth 2.0, such as your
                company's own login.
              </span>
            </span>
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
