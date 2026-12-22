"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import {
  DASH_DIALOG,
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import { LiveFingerprint, LiveKeyRound } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type {
  AuthEnvironmentKeys,
  CreatedAuthApp,
} from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import type { DomainProjectOption } from "@/lib/services/domain.service";
import { AuthVariables } from "./AuthVariables";
import { authRequest } from "./auth-api";

const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;
const NO_PROJECT = "none";

function toSlug(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
}

/** Name an app, then see its secret key once before opening it. */
export function CreateAuthAppDialog({
  open,
  onOpenChange,
  account,
  allowNoProject,
  projects,
  appsHref,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The account's URL slug; an app with no project belongs to it. */
  account: string;
  /** Offer "No project"; off inside a project's own scope. */
  allowNoProject: boolean;
  projects: DomainProjectOption[];
  appsHref: string;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  // Follows the name until someone edits it.
  const [typedSlug, setTypedSlug] = useState<string | null>(null);
  const [projectId, setProjectId] = useState(
    allowNoProject ? NO_PROJECT : (projects[0]?.id ?? ""),
  );
  const [saveVariables, setSaveVariables] = useState(true);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedAuthApp | null>(null);

  const slug = typedSlug ?? toSlug(name);
  const slugError =
    slug && !SLUG.test(slug)
      ? "Use 3 to 40 lowercase letters, numbers and dashes."
      : null;
  const project = projects.find((option) => option.id === projectId);
  const ready =
    Boolean(name.trim() && slug && !slugError) &&
    Boolean(project || projectId === NO_PROJECT);

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    try {
      setCreated(
        await authRequest<CreatedAuthApp>("", "The app wasn't created", {
          body: {
            account,
            name: name.trim(),
            projectId: project?.id ?? null,
            saveVariables: Boolean(project && saveVariables),
            slug,
          },
          method: "POST",
        }),
      );
    } catch (error) {
      toast.error(readableError(error, "The app wasn't created"));
    } finally {
      setBusy(false);
    }
  }

  function openApp() {
    if (!created) return;
    router.push(`${appsHref}/${created.development.id}`);
  }

  return (
    <Dialog
      onOpenChange={(next) => {
        // Closing after creation goes to the app: the key is gone either way.
        if (!next && created) openApp();
        else onOpenChange(next);
      }}
      open={open}
    >
      <DialogContent
        className={DASH_DIALOG}
        onInteractOutside={(event) => {
          // A stray click must not lose the only sight of the key.
          if (created) event.preventDefault();
        }}
      >
        {created ? (
          <div className="grid min-w-0 gap-5">
            <DashDialogHeader
              description={
                "It has two sides, each with its own users and keys. Copy both secret keys now; they aren't shown again."
              }
              icon={LiveKeyRound}
              title={`${created.name} is ready`}
            />
            <KeySet
              hint="For .env.local on your computer. Start here."
              keys={created.development}
              title="Development"
            />
            <KeySet
              hint={
                created.savedToProject
                  ? `Saved to ${created.projectName} for its next production deployment.`
                  : "For your live site's environment variables."
              }
              keys={created.production}
              title="Production"
            />
            <DialogFooter>
              <Button onClick={openApp} size="sm" variant="hero">
                I've copied them, open Development
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form className="grid gap-5" onSubmit={create}>
            <DashDialogHeader
              description="A separate set of users for your app. Most people make one for each product."
              icon={LiveFingerprint}
              title="Create Auth app"
            />
            <div className="grid gap-2">
              <Label className="text-xs" htmlFor="auth-app-name">
                Name
              </Label>
              <Input
                autoComplete="off"
                autoFocus
                className={DASH_FIELD}
                id="auth-app-name"
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
                placeholder="Northwind"
                required
                value={name}
              />
              <p className="text-[12px] text-muted-foreground">
                People see it on the sign-in form and in emails.
              </p>
            </div>
            <div className="grid gap-2">
              <Label className="text-xs" htmlFor="auth-app-slug">
                Address
              </Label>
              <Input
                aria-describedby="auth-app-slug-hint"
                aria-invalid={Boolean(slugError)}
                autoComplete="off"
                className={`${DASH_FIELD} font-geist-mono`}
                id="auth-app-slug"
                maxLength={40}
                onChange={(event) =>
                  setTypedSlug(event.target.value.toLowerCase())
                }
                placeholder="northwind"
                required
                spellCheck={false}
                value={slug}
              />
              <p
                className={
                  slugError
                    ? "text-[12px] text-destructive"
                    : "text-[12px] text-muted-foreground"
                }
                id="auth-app-slug-hint"
              >
                {slugError ??
                  "Your code uses it to reach Auth. The sign-in form goes on your own site. It can't be changed later."}
              </p>
            </div>
            {projects.length ? (
              <div className="grid gap-2">
                <Label className="text-xs">Project</Label>
                <Select onValueChange={setProjectId} value={projectId}>
                  <SelectTrigger
                    aria-label="Project"
                    className={`${DASH_FIELD} w-full`}
                  >
                    <SelectValue placeholder="Pick a project" />
                  </SelectTrigger>
                  <SelectContent className={DASH_MENU}>
                    {allowNoProject ? (
                      <SelectItem className={DASH_MENU_ITEM} value={NO_PROJECT}>
                        No project
                      </SelectItem>
                    ) : null}
                    {projects.map((option) => (
                      <SelectItem
                        className={DASH_MENU_ITEM}
                        key={option.id}
                        value={option.id}
                      >
                        {option.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {project ? (
              <div className="flex items-start justify-between gap-4 rounded-tile border border-border/60 p-3.5">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium">
                    Save to environment variables
                  </p>
                  <p className="mt-0.5 text-[12px] text-muted-foreground">
                    Production's keys, for {project.name}'s next production
                    deployment.
                  </p>
                </div>
                <Switch
                  aria-label="Save to environment variables"
                  checked={saveVariables}
                  onCheckedChange={setSaveVariables}
                />
              </div>
            ) : null}
            <DialogFooter className="gap-2">
              <Button
                disabled={busy}
                onClick={() => onOpenChange(false)}
                size="sm"
                type="button"
                variant="quiet"
              >
                Cancel
              </Button>
              <Button
                disabled={busy || !ready}
                size="sm"
                type="submit"
                variant="hero"
              >
                {busy ? "Creating…" : "Create app"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function KeySet({
  title,
  hint,
  keys,
}: {
  title: string;
  hint: string;
  keys: AuthEnvironmentKeys;
}) {
  return (
    <section className="grid min-w-0 gap-2">
      <div>
        <h3 className="text-[13px] font-medium">{title}</h3>
        <p className="mt-0.5 text-[12px] text-muted-foreground">{hint}</p>
      </div>
      <AuthVariables keys={keys} />
    </section>
  );
}
