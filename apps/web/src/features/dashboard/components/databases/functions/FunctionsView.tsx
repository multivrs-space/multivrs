"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { DashCard } from "@/components/dashboard/DashCard";
import { EmptyState } from "@/components/dashboard/EmptyState";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { Spinner } from "@/components/dashboard/Spinner";
import { LiveSquareFunction } from "@/components/icons/animated";
import { buttonVariants } from "@/components/ui/button-variants";
import { CodeGuide } from "@/features/dashboard/components/CodeGuide";
import { useApiResource } from "@/features/dashboard/lib/api-resource";
import type { DatabaseFunctions } from "@/features/dashboard/types/database-functions.types";
import { FunctionDeployments } from "./FunctionDeployments";
import { FunctionList } from "./FunctionList";
import { FunctionLogs } from "./FunctionLogs";
import { FunctionSchedule } from "./FunctionSchedule";
import { FunctionVariables } from "./FunctionVariables";
import { functionGuides } from "./functions-guide";

const TABS = [
  { label: "Functions", value: "list" },
  { label: "Logs", value: "logs" },
  { label: "Schedule", value: "schedule" },
  { label: "Variables", value: "variables" },
  { label: "Deployments", value: "deployments" },
] as const;
type Tab = (typeof TABS)[number]["value"];

/** The code that runs next to the database: what's there and what it did. */
export function FunctionsView({
  apiHref,
  databaseId,
}: {
  apiHref: string;
  databaseId: string;
}) {
  const path = `/api/databases/${databaseId}/functions`;
  const { data, error, reload } = useApiResource<DatabaseFunctions>(
    path,
    "The functions didn't load",
  );
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const asked = search.get("tab");
  const tab = TABS.find(({ value }) => value === asked)?.value ?? "list";

  function open(next: Tab, only?: string) {
    const to = new URLSearchParams(search);
    to.set("tab", next);
    if (only) to.set("function", only);
    else to.delete("function");
    router.replace(`${pathname}?${to}`, { scroll: false });
  }

  if (!data) {
    return error ? (
      <p className="text-[13px] text-rose-700 dark:text-rose-300">{error}</p>
    ) : (
      <div className="grid min-h-48 place-items-center">
        <Spinner />
      </div>
    );
  }
  if (!data.apiOn || !data.url) {
    return (
      <DashCard>
        <EmptyState
          actions={
            data.url ? (
              <Link
                className={buttonVariants({ size: "sm", variant: "hero" })}
                href={apiHref}
              >
                Turn on the API
              </Link>
            ) : undefined
          }
          description={
            data.url
              ? "Write queries, mutations and actions in TypeScript and run them next to your data. They use the database's keys, so turn its API on first."
              : "Functions aren't available in this environment yet."
          }
          glyph={LiveSquareFunction}
          title="Code next to your data"
        />
      </DashCard>
    );
  }
  const guide = (
    <CodeGuide
      description="A folder of TypeScript in your project, deployed with one command."
      guides={functionGuides(data.url)}
      title={
        data.deployed ? "Write more of them" : "Write your first functions"
      }
    >
      The secret key is on the API page. Keep it out of your repository.
    </CodeGuide>
  );
  return (
    <div className="grid grid-cols-1 gap-4">
      <SegmentedControl
        aria-label="Functions"
        className="max-w-full justify-self-start overflow-x-auto whitespace-nowrap"
        onChange={(next: Tab) => open(next)}
        options={[...TABS]}
        value={tab}
      />
      {tab === "logs" ? (
        <FunctionLogs
          key={search.get("function")}
          only={search.get("function")}
          onAll={() => open("logs")}
          path={path}
        />
      ) : tab === "schedule" ? (
        <FunctionSchedule
          canEdit={data.canEdit}
          crons={data.deployed?.crons ?? []}
          path={path}
        />
      ) : tab === "variables" ? (
        <FunctionVariables canEdit={data.canEdit} path={path} />
      ) : tab === "deployments" ? (
        <FunctionDeployments
          canEdit={data.canEdit}
          onChanged={reload}
          path={path}
        />
      ) : data.deployed ? (
        <>
          <FunctionList
            canEdit={data.canEdit}
            deployed={data.deployed}
            httpUrl={data.httpUrl}
            onLogs={(name) => open("logs", name)}
            path={path}
          />
          {guide}
        </>
      ) : (
        guide
      )}
    </div>
  );
}
