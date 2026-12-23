"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest } from "@/features/dashboard/lib/api-resource";
import type { StoredDocument } from "@/features/dashboard/types/database-documents.types";
import { readableError } from "@/lib/api/request.client";
import { geistMono } from "@/lib/dashboard-fonts";

/** One document as JSON, to add, change or delete. */
export function DocumentSheet({
  canEdit,
  collection,
  document,
  onClose,
  onSaved,
  path,
}: {
  canEdit: boolean;
  collection: string;
  /** Null to add one. */
  document: StoredDocument | null;
  onClose: () => void;
  onSaved: () => void;
  path: string;
}) {
  const [id, setId] = useState("");
  const [text, setText] = useState(() =>
    JSON.stringify(document?.body ?? {}, null, 2),
  );
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function send(method: "PUT" | "DELETE", body: unknown, failed: string) {
    setBusy(true);
    try {
      await apiRequest(path, failed, { body, method });
      onSaved();
      onClose();
    } catch (error) {
      toast.error(readableError(error, failed));
      setBusy(false);
      setDeleting(false);
    }
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch (error) {
      toast.error(`That isn't JSON yet. ${readableError(error, "")}`.trim());
      return;
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      toast.error("A document is an object: start it with {");
      return;
    }
    void send(
      "PUT",
      document
        ? { body, id: document.id, version: document.version }
        : { body, id: id.trim() || undefined },
      "The document wasn't saved",
    );
  }

  return (
    <Sheet onOpenChange={(open) => !open && onClose()} open>
      <SheetContent
        className={`${geistMono.variable} dashboard-surface w-full border-hairline bg-ink font-hanken sm:max-w-xl`}
        side="right"
      >
        <form className="flex h-full min-h-0 flex-col" onSubmit={save}>
          <SheetHeader className="border-b border-hairline">
            <SheetTitle className="truncate font-geist-mono">
              {document ? document.id : `Add to ${collection}`}
            </SheetTitle>
            <SheetDescription className="text-[12.5px]">
              {document
                ? `Version ${document.version}. Pages watching it see a change as soon as you save.`
                : "Any JSON object. It gets an id of its own if you don't give one."}
            </SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6">
            {document ? null : (
              <Input
                aria-label="Id"
                className={`${DASH_FIELD} shrink-0 font-geist-mono`}
                onChange={(event) => setId(event.target.value)}
                placeholder="_id (optional)"
                spellCheck={false}
                value={id}
              />
            )}
            <Textarea
              aria-label="Document"
              className={`${DASH_FIELD} min-h-64 flex-1 resize-none py-3 font-geist-mono text-[12.5px] leading-relaxed`}
              onChange={(event) => setText(event.target.value)}
              readOnly={!canEdit}
              spellCheck={false}
              value={text}
            />
          </div>
          <SheetFooter className="flex-row justify-end border-t border-hairline">
            {document && canEdit ? (
              <Button
                className="mr-auto"
                disabled={busy}
                onClick={() => setDeleting(true)}
                size="sm"
                type="button"
                variant="danger"
              >
                Delete
              </Button>
            ) : null}
            <Button onClick={onClose} size="sm" type="button" variant="quiet">
              {canEdit ? "Cancel" : "Close"}
            </Button>
            {canEdit ? (
              <Button disabled={busy} size="sm" type="submit" variant="hero">
                {busy ? "Saving…" : document ? "Save changes" : "Add document"}
              </Button>
            ) : null}
          </SheetFooter>
        </form>
        <ConfirmDialog
          busy={busy}
          description="It can't be brought back, except from a backup."
          onConfirm={() =>
            void send(
              "DELETE",
              { id: document?.id },
              "The document wasn't deleted",
            )
          }
          onOpenChange={setDeleting}
          open={deleting}
          title="Delete this document?"
        />
      </SheetContent>
    </Sheet>
  );
}
