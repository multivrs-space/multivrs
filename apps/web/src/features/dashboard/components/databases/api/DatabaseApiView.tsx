"use client";

import { useState } from "react";
import { toast } from "sonner";
import { DashCard } from "@/components/dashboard/DashCard";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { DASH_DIALOG } from "@/components/dashboard/menu";
import { Spinner } from "@/components/dashboard/Spinner";
import { LiveKeyRound, LiveNetwork } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { SecretKeyReveal } from "@/features/dashboard/components/auth-apps/SecretKeyReveal";
import { CodeGuide } from "@/features/dashboard/components/CodeGuide";
import {
  apiRequest,
  useApiResource,
} from "@/features/dashboard/lib/api-resource";
import type { DashboardAuthApp } from "@/features/dashboard/types/auth-app.types";
import type { DatabaseEnvironment } from "@/features/dashboard/types/database.types";
import type {
  DatabaseApi,
  DatabaseApiSecret,
} from "@/features/dashboard/types/database-api.types";
import { readableError } from "@/lib/api/request.client";
import { ApiKeys } from "./ApiKeys";
import { ApiSignInCard } from "./ApiSignInCard";
import { ApiTables } from "./ApiTables";
import { apiGuides } from "./api-guide";

/** The database's automatic API: keys, who to trust, and each table's rules. */
export function DatabaseApiView({
  authApps,
  databaseId,
  environment,
}: {
  authApps: DashboardAuthApp[];
  databaseId: string;
  environment: DatabaseEnvironment;
}) {
  const path = `/api/databases/${databaseId}/api`;
  const { data, error, reload } = useApiResource<DatabaseApi>(
    path,
    "The API's settings didn't load",
  );
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);

  async function act(task: () => Promise<unknown>, fallback: string) {
    setBusy(true);
    try {
      await task();
      reload();
      return true;
    } catch (failure) {
      toast.error(readableError(failure, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  }

  const enable = () =>
    act(async () => {
      const made = await apiRequest<DatabaseApiSecret>(
        path,
        "The API wasn't turned on",
        { method: "POST" },
      );
      setSecret(made.secretKey);
    }, "The API wasn't turned on");

  // A failed reload must not take a new key off the screen.
  if (error && !secret) {
    return (
      <p className="text-[13px] text-rose-700 dark:text-rose-300">{error}</p>
    );
  }
  if (!data) {
    return (
      <div className="grid min-h-48 place-items-center">
        <Spinner />
      </div>
    );
  }
  return (
    <div className="grid grid-cols-1 gap-4">
      {data.enabled && data.publicKey ? (
        <>
          <ApiKeys
            api={data}
            busy={busy}
            onDisable={() =>
              act(
                () =>
                  apiRequest(path, "The API wasn't turned off", {
                    method: "DELETE",
                  }),
                "The API wasn't turned off",
              )
            }
            onReplaceSecret={() =>
              act(async () => {
                const made = await apiRequest<DatabaseApiSecret>(
                  `${path}/secret`,
                  "The key wasn't replaced",
                  { method: "POST" },
                );
                setSecret(made.secretKey);
              }, "The key wasn't replaced")
            }
          />
          <ApiTables api={data} onSaved={reload} path={path} />
          <ApiSignInCard
            api={data}
            authApps={authApps}
            environment={environment}
            onSaved={reload}
            path={path}
          />
          <CodeGuide
            description="No server of your own in between."
            guides={apiGuides(
              data,
              authApps.some(({ issuer }) => issuer === data.signIn?.issuer),
            )}
            title="Use it in your app"
          >
            Put the public key in your pages. Keep the secret key on your
            server: it isn't held to any rule.
          </CodeGuide>
        </>
      ) : (
        <DashCard>
          <EmptyState
            actions={
              data.url && data.canEdit ? (
                <Button
                  disabled={busy}
                  onClick={() => void enable()}
                  size="sm"
                  variant="hero"
                >
                  {busy ? "Turning on…" : "Turn on the API"}
                </Button>
              ) : undefined
            }
            description={
              data.url
                ? "Let your app's pages read and change tables without a server of your own. Every table stays closed until you say who may see which rows."
                : "The database API isn't available in this environment yet."
            }
            glyph={LiveNetwork}
            title="An API for your tables"
          />
        </DashCard>
      )}
      <Dialog onOpenChange={(open) => !open && setSecret(null)} open={!!secret}>
        <DialogContent className={DASH_DIALOG} keepOpen>
          <DashDialogHeader
            description="For your server only: it can read and change everything. Copy it now, as it can't be shown again."
            icon={LiveKeyRound}
            title="Your secret key"
          />
          <SecretKeyReveal value={secret ?? ""} />
          <DialogFooter>
            <Button onClick={() => setSecret(null)} size="sm" variant="hero">
              I've copied it
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
