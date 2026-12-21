"use client";

import { useState } from "react";
import { toast } from "sonner";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG } from "@/components/dashboard/menu";
import { LiveShieldCheck } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import {
  API_ACTIONS,
  type ApiRule,
  type ApiTable,
} from "@/features/dashboard/types/database-api.types";
import { readableError } from "@/lib/api/request.client";
import { ApiRuleField } from "./ApiRuleField";
import { firstRules } from "./api-rules";

/** Choose who may read, add, change and delete one table's rows. */
export function ApiRulesDialog({
  onClose,
  onSaved,
  path,
  table,
  trustsSignIns,
}: {
  onClose: () => void;
  onSaved: () => void;
  path: string;
  table: ApiTable;
  /** Whether the API knows whose sign-ins to believe. */
  trustsSignIns: boolean;
}) {
  const [rules, setRules] = useState(
    table.open ? table.rules : () => firstRules(table),
  );
  const [busy, setBusy] = useState(false);
  const all: ApiRule[] = Object.values(rules);
  const needsSignIn = all.some(
    ({ who }) => who === "owner" || who === "signed_in",
  );
  const openToAll = API_ACTIONS.some(
    (action) => action !== "select" && rules[action].who === "everyone",
  );
  const blind =
    rules.select.who === "nobody" &&
    (rules.update.who !== "nobody" || rules.delete.who !== "nobody");
  const complete = all.every(
    (rule) => rule.who !== "custom" || rule.sql.trim() !== "",
  );

  async function save(open: boolean) {
    setBusy(true);
    try {
      await apiRequest(`${path}/rules`, "The rules weren't saved", {
        body: { open, rules, table: table.name },
        method: "PUT",
      });
      toast.success(open ? `${table.name} is open` : `${table.name} is closed`);
      onSaved();
      onClose();
    } catch (error) {
      toast.error(readableError(error, "The rules weren't saved"));
      setBusy(false);
    }
  }

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent
        className={`${DASH_DIALOG} max-h-[90dvh] overflow-y-auto sm:max-w-xl`}
      >
        <DashDialogHeader
          description="What people get through the API, row by row."
          icon={LiveShieldCheck}
          title={`Who may use ${table.name}?`}
        />
        <div className="grid gap-3">
          {API_ACTIONS.map((action) => (
            <ApiRuleField
              action={action}
              key={action}
              onChange={(rule) => setRules({ ...rules, [action]: rule })}
              rule={rules[action]}
              table={table}
            />
          ))}
        </div>
        {needsSignIn && !trustsSignIns ? (
          <Note>
            Choose whose sign-ins to trust, further down the API page. Until
            then nobody counts as signed in.
          </Note>
        ) : null}
        {openToAll ? (
          <Note>
            Anyone who finds your public key, which is in your pages, can do
            what's set to Everyone.
          </Note>
        ) : null}
        {blind ? (
          <Note>
            People can only change or delete rows they can read, so give Read a
            rule as well.
          </Note>
        ) : null}
        <DialogFooter className="gap-2">
          {table.open ? (
            <Button
              className="sm:mr-auto"
              disabled={busy}
              onClick={() => void save(false)}
              size="sm"
              variant="danger"
            >
              Close table
            </Button>
          ) : null}
          <Button disabled={busy} onClick={onClose} size="sm" variant="quiet">
            Cancel
          </Button>
          <Button
            disabled={busy || !complete}
            onClick={() => void save(true)}
            size="sm"
            variant="hero"
          >
            {busy ? "Saving…" : table.open ? "Save rules" : "Open table"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[12.5px] leading-relaxed text-amber-700 dark:text-amber-300">
      {children}
    </p>
  );
}
