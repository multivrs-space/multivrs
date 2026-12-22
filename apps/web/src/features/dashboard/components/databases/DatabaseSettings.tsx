"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { responseError } from "@/components/ConfirmDialog";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { LiveTrash } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProjectChoiceCard } from "@/features/dashboard/components/ProjectChoiceCard";
import type { DatabaseDetail } from "@/features/dashboard/types/database.types";
import { readableError } from "@/lib/api/request.client";
import type { DomainProjectOption } from "@/lib/services/domain.service";

/** Change its project. Delete the database, or only its Development side, after typing its name. */
export function DatabaseSettings({
  database,
  backHref,
  projects,
}: {
  database: DatabaseDetail;
  backHref: string;
  projects: DomainProjectOption[];
}) {
  const router = useRouter();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const development = database.environment === "development";
  const expected = development ? `${database.name}-dev` : database.name;
  const confirmed = typed.trim() === expected;
  const title = development ? "Delete Development" : "Delete database";

  async function remove(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || busy) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/databases/${database.id}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        throw new Error(
          await responseError(response, "The database wasn't deleted"),
        );
      }
      toast.success(
        development
          ? "Development was deleted"
          : `${database.name} was deleted`,
      );
      router.push(
        development && database.siblingId
          ? `${backHref}/${database.siblingId}`
          : backHref,
      );
      router.refresh();
    } catch (error) {
      toast.error(readableError(error, "The database wasn't deleted"));
      setBusy(false);
    }
  }

  return (
    <>
      <ProjectChoiceCard
        connects="Its connection string is saved to the project's variables, and its rules recognise the project's Auth users."
        description="People who can open the project can open this database."
        helperText={
          database.environmentKey
            ? "Its variable moves with it. The old project loses it at its next deployment."
            : undefined
        }
        path={`/api/databases/${database.id}`}
        projectId={database.project?.id ?? null}
        projects={projects}
      />
      <DashCard className="border border-rose-500/20">
        <DashCardHeader
          description={
            development
              ? "Removes every table and row in Development. Production isn't touched. This can't be undone."
              : database.siblingId
                ? "Removes every table and row in it, and its Development side. This can't be undone."
                : "Removes every table and row in it. This can't be undone."
          }
          icon={LiveTrash}
          title={title}
        />
        <form className="grid gap-3 p-5 pt-4" onSubmit={remove}>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {database.environmentKey && database.project
              ? `${database.project.name}'s ${database.environmentKey} variable is removed too, if it still points here. Deployments already running keep the old value until they're replaced, and their queries will fail.`
              : "Anything still connecting to it will start failing."}
          </p>
          <label
            className="text-[12px] text-muted-foreground"
            htmlFor="delete-database-name"
          >
            Type{" "}
            <code className="font-geist-mono text-foreground">{expected}</code>{" "}
            to confirm
          </label>
          <div className="flex flex-wrap gap-2">
            <Input
              autoComplete="off"
              className={`${DASH_FIELD} max-w-xs font-geist-mono`}
              id="delete-database-name"
              onChange={(event) => setTyped(event.target.value)}
              spellCheck={false}
              value={typed}
            />
            <Button
              disabled={!confirmed || busy}
              size="sm"
              type="submit"
              variant="danger"
            >
              {busy ? "Deleting…" : title}
            </Button>
          </div>
        </form>
      </DashCard>
    </>
  );
}
