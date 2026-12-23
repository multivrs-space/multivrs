"use client";

import { useParams, useRouter } from "next/navigation";
import { Suspense, useState } from "react";
import { toast } from "sonner";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG } from "@/components/dashboard/menu";
import { LivePlus } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { MailCreateFields } from "@/features/mail/MailCreateFields";
import {
  MAILBOX_CONNECTS,
  MailProjectSelect,
} from "@/features/mail/MailProjectSelect";
import { useMailResources } from "@/features/mail/mail-context";
import { submitMailResource } from "@/features/mail/mail-resource.client";
import {
  type CreateMailView,
  createMailLabel,
} from "@/features/mail/mail-resource-form";
import {
  MailSecretReveal,
  type SmtpConnection,
} from "@/features/mail/resources/MailSecretReveal";
import { mailResourceView } from "@/features/mail/resources/mail-resource-views";

/** What works better inside a project: it's connected to the rest of it. */
const PROJECT_VIEWS = new Set<CreateMailView>([
  "domains",
  "mailboxes",
  "credentials",
  "webhooks",
]);

/** A domain is asked about once it's verified; a webhook has nothing to link. */
const CONNECTS: Partial<Record<CreateMailView, string>> = {
  credentials:
    "If it's a live API key, it's saved as MULTIVRS_API_KEY for the next production deployment, unless there's one already.",
  mailboxes: MAILBOX_CONNECTS,
};

/** Waits for the account's resources by itself, so the dialog never does. */
function Fields({ view }: { view: CreateMailView }) {
  return <MailCreateFields resources={useMailResources()} view={view} />;
}

/** Create any mail resource; secrets are revealed once before closing. */
export function MailCreateDialog({
  onOpenChange,
  open,
  projectId,
  view,
}: {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  projectId?: string;
  view: CreateMailView;
}) {
  const router = useRouter();
  const params = useParams<{ username?: string; scope?: string }>();
  const [saving, setSaving] = useState(false);
  const [secret, setSecret] = useState<string>();
  const [savedToProject, setSavedToProject] = useState(false);
  const [connection, setConnection] = useState<SmtpConnection>();
  const noun = createMailLabel(view).toLowerCase();

  function change(next: boolean) {
    if (!next && secret) {
      setSecret(undefined);
      setConnection(undefined);
      router.refresh();
    }
    onOpenChange(next);
  }
  function submit(formData: FormData) {
    setSaving(true);
    const chosen =
      projectId ?? (String(formData.get("projectId") ?? "") || undefined);
    void submitMailResource(view, formData, chosen, params.username).then(
      (result) => {
        setSaving(false);
        if (!result.ok) {
          toast.error(result.message);
          return;
        }
        toast.success(`${createMailLabel(view)} created`);
        if (result.secret) {
          setSecret(result.secret);
          setSavedToProject(result.savedToProject);
          setConnection(result.connection);
          // The list behind is reloaded once the secret has been copied.
          return;
        }
        onOpenChange(false);
        if (
          view === "domains" &&
          result.id &&
          params.username &&
          params.scope
        ) {
          if (result.setupError) {
            toast.warning("Domain added, but automatic DNS needs attention");
          } else if (result.dnsMode === "automatic") {
            toast.info("Multivrs added the required DNS records automatically");
          }
          router.push(
            `/${params.username}/${params.scope}/email/domains/${result.id}`,
          );
        }
        router.refresh();
      },
    );
  }
  return (
    <Dialog onOpenChange={change} open={open}>
      <DialogContent className={DASH_DIALOG} keepOpen={Boolean(secret)}>
        <DashDialogHeader
          description={
            secret
              ? view === "credentials"
                ? savedToProject
                  ? "Saved to the project for its next production deployment. Copy it if you need it elsewhere; Multivrs keeps only a hash."
                  : "Store it in a secret manager; Multivrs keeps only a hash."
                : "Store it in a secret manager; it is shown only this once."
              : `Stored in Multivrs for ${projectId ? "this project" : "this account"}.`
          }
          icon={mailResourceView(view).icon}
          title={secret ? "Copy your secret" : `New ${noun}`}
        />
        {secret ? (
          <MailSecretReveal
            connection={connection}
            onDone={() => change(false)}
            secret={secret}
          />
        ) : (
          <form action={submit} className="space-y-4">
            <Suspense
              fallback={
                <span className="skeleton block h-24 w-full rounded-tile" />
              }
            >
              <Fields view={view} />
            </Suspense>
            {PROJECT_VIEWS.has(view) ? (
              <MailProjectSelect
                connects={CONNECTS[view]}
                fixed={Boolean(projectId)}
                value={null}
              />
            ) : null}
            <DialogFooter>
              <Button
                data-icon-trigger
                disabled={saving}
                size="sm"
                type="submit"
                variant="hero"
              >
                <LivePlus strokeWidth={2} />
                {saving ? "Creating…" : `Create ${noun}`}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
