"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { responseError } from "@/components/ConfirmDialog";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import {
  DASH_DIALOG,
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import { LiveDatabase } from "@/components/icons/animated";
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
import type { DatabaseLocationOption } from "@/features/dashboard/constants/database-options";
import type { DashboardDatabase } from "@/features/dashboard/types/database.types";
import { readableError } from "@/lib/api/request.client";
import type { DomainProjectOption } from "@/lib/services/domain.service";

const NAME = /^[a-z0-9][a-z0-9-]*$/;
const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

const NO_PROJECT = "none";

/**
 * Name a database and, optionally, attach it to a project and save its
 * connection string there; then open it.
 */
export function CreateDatabaseDialog({
  open,
  onOpenChange,
  account,
  allowNoProject,
  projects,
  locations,
  databasesHref,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The account's URL slug; a database with no project belongs to it. */
  account: string;
  /** Offer "No project"; off inside a project's own scope. */
  allowNoProject: boolean;
  projects: DomainProjectOption[];
  /** Where databases can live, default first, with their Postgres versions. */
  locations: DatabaseLocationOption[];
  /** e.g. /acme/~/databases; the new database opens under it. */
  databasesHref: string;
}) {
  const router = useRouter();
  const [projectId, setProjectId] = useState(
    allowNoProject ? NO_PROJECT : (projects[0]?.id ?? ""),
  );
  const [name, setName] = useState("main");
  const [saveVariable, setSaveVariable] = useState(true);
  const [variable, setVariable] = useState("DATABASE_URL");
  const [development, setDevelopment] = useState(true);
  const [location, setLocation] = useState(locations[0]?.location ?? "");
  const versions =
    locations.find((option) => option.location === location)?.versions ?? [];
  // Newest first by default.
  const [postgresVersion, setPostgresVersion] = useState(
    locations[0]?.versions.at(-1) ?? "",
  );
  const [busy, setBusy] = useState(false);
  const project = projects.find((option) => option.id === projectId);
  const nameError =
    name && !NAME.test(name)
      ? "Use lowercase letters, numbers and dashes."
      : null;
  const variableError =
    project && saveVariable && variable && !KEY.test(variable)
      ? "Letters, numbers and underscores, not starting with a number."
      : null;
  const ready =
    Boolean((project || projectId === NO_PROJECT) && name) &&
    Boolean(location && postgresVersion) &&
    !nameError &&
    !variableError &&
    (!project || !saveVariable || Boolean(variable));

  async function create(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/databases", {
        body: JSON.stringify({
          account,
          development,
          environmentKey: project && saveVariable ? variable : null,
          location,
          name,
          postgresVersion,
          projectId: project ? project.id : null,
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      if (!response.ok) {
        throw new Error(
          await responseError(response, "The database wasn't created"),
        );
      }
      const database = (await response.json()) as DashboardDatabase;
      toast.success(
        database.environmentKey
          ? `${database.name} is ready and saved as ${database.environmentKey}`
          : `${database.name} is ready`,
      );
      onOpenChange(false);
      router.push(`${databasesHref}/${database.id}`);
    } catch (error) {
      toast.error(readableError(error, "The database wasn't created"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className={DASH_DIALOG}>
        <form className="grid gap-5" onSubmit={create}>
          <DashDialogHeader
            description="A Postgres database with its own login. Only this project's code and people who can edit it can reach it."
            icon={LiveDatabase}
            title="Create database"
          />
          <div className="grid gap-2">
            <Label className="text-xs" htmlFor="database-name">
              Name
            </Label>
            <Input
              aria-invalid={Boolean(nameError)}
              autoComplete="off"
              className={`${DASH_FIELD} font-geist-mono`}
              id="database-name"
              onChange={(event) => setName(event.target.value.toLowerCase())}
              placeholder="main"
              required
              spellCheck={false}
              value={name}
            />
            {nameError ? (
              <p className="text-[12px] text-destructive">{nameError}</p>
            ) : null}
          </div>
          <div className="grid gap-2">
            <Label className="text-xs">Project</Label>
            <Select
              onValueChange={(value) => setProjectId(value ?? NO_PROJECT)}
              value={projectId}
            >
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
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-2">
              <Label className="text-xs">Location</Label>
              <Select
                onValueChange={(value) => {
                  setLocation(value);
                  const next =
                    locations.find((option) => option.location === value)
                      ?.versions ?? [];
                  if (!next.includes(postgresVersion)) {
                    setPostgresVersion(next.at(-1) ?? "");
                  }
                }}
                value={location}
              >
                <SelectTrigger
                  aria-label="Location"
                  className={`${DASH_FIELD} w-full`}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={DASH_MENU}>
                  {locations.map((option) => (
                    <SelectItem
                      className={DASH_MENU_ITEM}
                      key={option.location}
                      value={option.location}
                    >
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-2">
              <Label className="text-xs">Postgres version</Label>
              <Select
                onValueChange={setPostgresVersion}
                value={postgresVersion}
              >
                <SelectTrigger
                  aria-label="Postgres version"
                  className={`${DASH_FIELD} w-full`}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={DASH_MENU}>
                  {[...versions].reverse().map((version) => (
                    <SelectItem
                      className={DASH_MENU_ITEM}
                      key={version}
                      value={version}
                    >
                      Postgres {version}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <p className="text-[12px] text-muted-foreground sm:col-span-2">
              More locations and versions are added as they're requested.
            </p>
          </div>
          <div className="flex items-start justify-between gap-4 rounded-tile border border-border/60 p-3.5">
            <div className="min-w-0">
              <p className="text-[13px] font-medium">Add Development</p>
              <p className="mt-0.5 text-[12px] text-muted-foreground">
                A second database to build and test on, so your computer never
                touches real data.
              </p>
            </div>
            <Switch
              aria-label="Add Development"
              checked={development}
              onCheckedChange={setDevelopment}
            />
          </div>
          {project ? (
            <div className="grid gap-3 rounded-tile border border-border/60 p-3.5">
              <div className="flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <p className="text-[13px] font-medium">
                    Save to environment variables
                  </p>
                  <p className="mt-0.5 text-[12px] text-muted-foreground">
                    {`${project.name}'s next deployment can connect to Production with it.`}
                  </p>
                </div>
                <Switch
                  aria-label="Save to environment variables"
                  checked={saveVariable}
                  onCheckedChange={setSaveVariable}
                />
              </div>
              {saveVariable ? (
                <div className="grid gap-2">
                  <Input
                    aria-invalid={Boolean(variableError)}
                    aria-label="Variable name"
                    autoComplete="off"
                    className={`${DASH_FIELD} font-geist-mono`}
                    onChange={(event) =>
                      setVariable(event.target.value.toUpperCase())
                    }
                    spellCheck={false}
                    value={variable}
                  />
                  {variableError ? (
                    <p className="text-[12px] text-destructive">
                      {variableError}
                    </p>
                  ) : null}
                </div>
              ) : null}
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
              {busy ? "Creating…" : "Create database"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
