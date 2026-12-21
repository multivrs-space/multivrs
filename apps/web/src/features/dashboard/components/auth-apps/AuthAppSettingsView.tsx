"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import {
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import {
  LiveBoxes,
  LiveSettings,
  LiveTrash,
} from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  SettingsCard,
  SettingsCardBody,
  SettingsCardFooter,
} from "@/features/dashboard/components/settings/SettingsCard";
import type { AuthAppDetail } from "@/features/dashboard/types/auth-app.types";
import { readableError } from "@/lib/api/request.client";
import type { DomainProjectOption } from "@/lib/services/domain.service";
import { AuthCopySettings } from "./AuthCopySettings";
import { authRequest } from "./auth-api";

const NO_PROJECT = "none";

/** Rename an app, move it between projects, or delete it. */
export function AuthAppSettingsView({
  app,
  projects,
  backHref,
}: {
  app: AuthAppDetail;
  projects: DomainProjectOption[];
  backHref: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(app.name);
  const linked = app.project?.id ?? NO_PROJECT;
  const [projectId, setProjectId] = useState(linked);

  async function update(body: unknown, done: string) {
    setBusy(true);
    try {
      await authRequest(`/${app.id}`, "The change wasn't saved", {
        body,
        method: "PATCH",
      });
      toast.success(done);
      router.refresh();
    } catch (error) {
      toast.error(readableError(error, "The change wasn't saved"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SettingsCard id="name">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void update({ name: name.trim() }, "Name saved");
          }}
        >
          <SettingsCardBody
            description="Shown here, and to people signing in unless you set another name under Branding."
            icon={LiveSettings}
            title="Name"
          >
            <Input
              aria-label="Name"
              autoComplete="off"
              className={`${DASH_FIELD} max-w-md`}
              maxLength={100}
              onChange={(event) => setName(event.target.value)}
              required
              value={name}
            />
          </SettingsCardBody>
          <SettingsCardFooter
            action={
              <Button
                disabled={busy || !name.trim() || name.trim() === app.name}
                size="sm"
                type="submit"
                variant="hero"
              >
                Save
              </Button>
            }
          />
        </form>
      </SettingsCard>
      <SettingsCard id="project">
        <SettingsCardBody
          description="People who can open the project can open this app, with the same role. Without one, it's open to your whole team."
          icon={LiveBoxes}
          title="Project"
        >
          <Select onValueChange={setProjectId} value={projectId}>
            <SelectTrigger
              aria-label="Project"
              className={`${DASH_FIELD} w-full max-w-md`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className={DASH_MENU}>
              <SelectItem className={DASH_MENU_ITEM} value={NO_PROJECT}>
                No project
              </SelectItem>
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
        </SettingsCardBody>
        <SettingsCardFooter
          action={
            <Button
              disabled={busy || projectId === linked}
              onClick={() =>
                void update(
                  { projectId: projectId === NO_PROJECT ? null : projectId },
                  "Project saved",
                )
              }
              size="sm"
              variant="hero"
            >
              Save
            </Button>
          }
          helperText="Environment variables aren't moved between projects."
        />
      </SettingsCard>
      {app.siblingId ? <AuthCopySettings app={app} /> : null}
      {app.canDelete ? <DeleteApp app={app} backHref={backHref} /> : null}
    </>
  );
}

function DeleteApp({
  app,
  backHref,
}: {
  app: AuthAppDetail;
  backHref: string;
}) {
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const confirmed = typed.trim() === app.slug;
  const development = app.environment === "development";
  const what = development ? "Development" : app.name;
  const action = development ? "Delete Development" : "Delete app";

  async function remove(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || busy) return;
    setBusy(true);
    try {
      await authRequest(`/${app.id}`, "The app wasn't deleted", {
        method: "DELETE",
      });
      toast.success(`${what} was deleted`);
      router.push(
        development && app.siblingId
          ? `${backHref}/${app.siblingId}`
          : backHref,
      );
      router.refresh();
    } catch (error) {
      toast.error(readableError(error, "The app wasn't deleted"));
      setBusy(false);
    }
  }

  return (
    <SettingsCard danger id="delete">
      <form onSubmit={remove}>
        <SettingsCardBody
          description={
            development
              ? "Removes Development's users, keys, settings and logs. Production isn't touched, and you can add a fresh Development afterwards. This can't be undone."
              : "Removes every user, session, key and log, in Production and Development, and takes its sign-in pages down. This can't be undone."
          }
          icon={LiveTrash}
          title={action}
        >
          <label
            className="grid gap-2 text-[12.5px] text-muted-foreground"
            htmlFor="delete-app"
          >
            <span>
              Type{" "}
              <code className="font-geist-mono text-foreground">
                {app.slug}
              </code>{" "}
              to confirm
            </span>
            <Input
              autoComplete="off"
              className={`${DASH_FIELD} max-w-xs font-geist-mono`}
              id="delete-app"
              onChange={(event) => setTyped(event.target.value)}
              spellCheck={false}
              value={typed}
            />
          </label>
        </SettingsCardBody>
        <SettingsCardFooter
          action={
            <Button
              disabled={!confirmed || busy}
              size="sm"
              type="submit"
              variant="danger"
            >
              {busy ? "Deleting…" : action}
            </Button>
          }
          danger
          helperText={
            development
              ? "Only test accounts go with it."
              : "Everyone in it loses their account."
          }
        />
      </form>
    </SettingsCard>
  );
}
