"use client";

import { X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { LiveShieldCheck } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import { API_ACTIONS } from "@/features/dashboard/types/database-api.types";
import type {
  DocumentCollection,
  DocumentRule,
} from "@/features/dashboard/types/database-documents.types";
import { readableError } from "@/lib/api/request.client";
import { ApiRuleField } from "../api/ApiRuleField";
import { RuleNotes } from "../api/RuleNotes";

type Tab = "rules" | "indexes" | "schema";

/** Who may use a collection, what's fast to find in it, and its shape. */
export function CollectionSettings({
  collection,
  onChanged,
  onClose,
  path,
  trustsSignIns,
}: {
  collection: DocumentCollection;
  onChanged: () => void;
  onClose: () => void;
  path: string;
  trustsSignIns: boolean;
}) {
  const [tab, setTab] = useState<Tab>("rules");
  const [rules, setRules] = useState(collection.rules);
  const [fields, setFields] = useState("");
  const [schema, setSchema] = useState(
    collection.schema ? JSON.stringify(collection.schema, null, 2) : "",
  );
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);

  /** Send a change; true once it's in. */
  async function send(
    to: string,
    method: string,
    body: unknown,
    failed: string,
  ): Promise<boolean> {
    setBusy(true);
    try {
      await apiRequest(to, failed, { body, method });
      onChanged();
      return true;
    } catch (error) {
      toast.error(readableError(error, failed));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    let body: object = { rules };
    if (tab === "schema") {
      try {
        body = { schema: schema.trim() ? JSON.parse(schema) : null };
      } catch {
        toast.error("The schema isn't JSON yet");
        return;
      }
    }
    if (await send(path, "PATCH", body, "The change wasn't saved")) {
      toast.success("Saved");
      onClose();
    }
  }

  const index = (method: "POST" | "DELETE", of: string[], failed: string) =>
    send(`${path}/indexes`, method, { fields: of }, failed);

  return (
    <Dialog onOpenChange={(open) => !open && !busy && onClose()} open>
      <DialogContent
        className={`${DASH_DIALOG} max-h-[90dvh] overflow-y-auto sm:max-w-xl`}
      >
        <DashDialogHeader
          description="Your server's secret key isn't held to the rules, but it is to the schema."
          icon={LiveShieldCheck}
          title={collection.name}
        />
        <SegmentedControl
          aria-label="Setting"
          onChange={setTab}
          options={[
            { label: "Rules", value: "rules" },
            { label: "Indexes", value: "indexes" },
            { label: "Schema", value: "schema" },
          ]}
          value={tab}
        />
        {tab === "rules" ? (
          <div className="grid gap-3">
            {API_ACTIONS.map((action) => (
              <ApiRuleField
                action={action}
                key={action}
                onChange={(rule) =>
                  setRules({ ...rules, [action]: rule as DocumentRule })
                }
                rule={rules[action]}
              />
            ))}
            <RuleNotes rules={rules} trustsSignIns={trustsSignIns} />
          </div>
        ) : tab === "indexes" ? (
          <div className="grid gap-3">
            <p className="text-[12.5px] text-muted-foreground">
              Past 5,000 documents, finding or sorting by a field needs an index
              on it. For several, put the one you match exactly first.
            </p>
            {collection.indexes.length ? (
              <ul className="divide-y divide-hairline rounded-tile border border-hairline">
                {collection.indexes.map((of) => (
                  <li
                    className="flex items-center gap-3 py-2 pr-2 pl-3.5"
                    key={of.join()}
                  >
                    <span className="min-w-0 flex-1 truncate font-geist-mono text-[12.5px]">
                      {of.join(", ")}
                    </span>
                    <Button
                      aria-label={`Remove the index on ${of.join(", ")}`}
                      disabled={busy}
                      onClick={() =>
                        void index("DELETE", of, "The index wasn't removed")
                      }
                      size="icon-sm"
                      type="button"
                      variant="quiet"
                    >
                      <X />
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <form
              className="flex gap-2"
              onSubmit={async (event) => {
                event.preventDefault();
                const of = fields.split(",").map((one) => one.trim());
                if (await index("POST", of, "The index wasn't made")) {
                  setFields("");
                }
              }}
            >
              <Input
                aria-label="Fields to index"
                className={`${DASH_FIELD} font-geist-mono`}
                onChange={(event) => setFields(event.target.value)}
                placeholder="room, _createdAt"
                spellCheck={false}
                value={fields}
              />
              <Button
                disabled={busy || !fields.trim()}
                size="sm"
                type="submit"
                variant="raised"
              >
                {busy ? "Working…" : "Add index"}
              </Button>
            </form>
          </div>
        ) : (
          <div className="grid gap-2">
            <p className="text-[12.5px] text-muted-foreground">
              Optional. With a JSON Schema here, a document that doesn't fit is
              refused. Those already in the collection stay as they are.
            </p>
            <Textarea
              aria-label="JSON Schema"
              className={`${DASH_FIELD} h-auto min-h-56 py-3 font-geist-mono text-[12.5px] leading-relaxed`}
              onChange={(event) => setSchema(event.target.value)}
              placeholder={`{\n  "type": "object",\n  "required": ["title"],\n  "properties": {\n    "title": { "type": "string" }\n  }\n}`}
              spellCheck={false}
              value={schema}
            />
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button
            className="sm:mr-auto"
            disabled={busy}
            onClick={() => setDeleting(true)}
            size="sm"
            type="button"
            variant="danger"
          >
            Delete collection
          </Button>
          <Button
            disabled={busy}
            onClick={onClose}
            size="sm"
            type="button"
            variant="quiet"
          >
            {tab === "indexes" ? "Done" : "Cancel"}
          </Button>
          {tab === "indexes" ? null : (
            <Button
              disabled={busy}
              onClick={() => void save()}
              size="sm"
              type="button"
              variant="hero"
            >
              {busy ? "Saving…" : `Save ${tab}`}
            </Button>
          )}
        </DialogFooter>
        <ConfirmDialog
          busy={busy}
          description="Every document in it goes too. It can't be brought back, except from a backup."
          onConfirm={async () => {
            const gone = await send(
              path,
              "DELETE",
              undefined,
              "The collection wasn't deleted",
            );
            if (gone) onClose();
          }}
          onOpenChange={setDeleting}
          open={deleting}
          title={`Delete ${collection.name}?`}
        />
      </DialogContent>
    </Dialog>
  );
}
