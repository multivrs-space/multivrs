"use client";

import { useState } from "react";
import { toast } from "sonner";
import { StatusOrb } from "@/components/dashboard/StatusOrb";
import { LiveShieldCheck } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import type { DatabaseApi } from "@/features/dashboard/types/database-api.types";
import { readableError } from "@/lib/api/request.client";
import { ApiRulesDialog } from "./ApiRulesDialog";
import { rulesInShort } from "./api-rules";

/** Every table, and who may do what with its rows. */
export function ApiTables({
  api,
  onSaved,
  path,
}: {
  api: DatabaseApi;
  onSaved: () => void;
  path: string;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const table = api.tables.find((one) => one.name === editing);

  async function setLive(name: string, live: boolean) {
    setSwitching(name);
    try {
      await apiRequest(`${path}/live`, "Live updates weren't changed", {
        body: { live, table: name },
        method: "PUT",
      });
      onSaved();
    } catch (error) {
      toast.error(readableError(error, "Live updates weren't changed"));
    } finally {
      setSwitching(null);
    }
  }

  return (
    <SettingsCard id="rules">
      <SettingsCardBody
        description="A table is closed until you open it and choose who sees which rows. The database itself enforces this, whatever a page asks for. Turn on Live and pages can watch a table: they get their own rows again the moment those change."
        icon={LiveShieldCheck}
        title="Who sees what"
      >
        {api.tables.length ? (
          <ul className="divide-y divide-hairline rounded-tile border border-hairline">
            {api.tables.map((one) => (
              <li
                className="flex items-center gap-3 py-2.5 pr-2 pl-3.5"
                key={one.name}
              >
                <StatusOrb
                  label={one.open ? "Open" : "Closed"}
                  tone={one.open ? "ready" : "queued"}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-geist-mono text-[13px]">
                    {one.name}
                  </p>
                  <p className="truncate text-[12px] text-muted-foreground">
                    {one.open ? rulesInShort(one) : "Closed"}
                  </p>
                </div>
                <label
                  className="flex shrink-0 items-center gap-2 text-[12px] text-muted-foreground"
                  htmlFor={`live-${one.name}`}
                >
                  Live
                  <Switch
                    checked={one.live}
                    disabled={!api.canEdit || switching !== null}
                    id={`live-${one.name}`}
                    onCheckedChange={(live) => void setLive(one.name, live)}
                  />
                </label>
                {api.canEdit ? (
                  <Button
                    onClick={() => setEditing(one.name)}
                    size="xs"
                    variant="raised"
                  >
                    {one.open ? "Edit" : "Open"}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-muted-foreground">
            No tables yet. Make one under Tables or SQL and it shows here.
          </p>
        )}
      </SettingsCardBody>
      <SettingsCardFooter helperText="Only tables in the public schema. Your app's own connection isn't held to these rules." />
      {table ? (
        <ApiRulesDialog
          key={table.name}
          onClose={() => setEditing(null)}
          onSaved={onSaved}
          path={path}
          table={table}
          trustsSignIns={api.signIn !== null}
        />
      ) : null}
    </SettingsCard>
  );
}
