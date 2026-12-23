"use client";

import { Play } from "lucide-react";
import { useState } from "react";
import { CopyButton } from "@/components/CopyButton";
import { DashCard, DashCardHeader } from "@/components/dashboard/DashCard";
import { DASH_FIELD } from "@/components/dashboard/menu";
import { LiveGlobe, LiveSquareFunction } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { relativeTime } from "@/features/dashboard/lib/relative-time";
import type {
  DeployedFunction,
  FunctionDeployment,
} from "@/features/dashboard/types/database-functions.types";
import { cn } from "@/lib/utils";
import { argsLine } from "./function-args";
import { RunFunctionSheet } from "./RunFunctionSheet";

/** Every function that's running now, and the addresses made with http(). */
export function FunctionList({
  canEdit,
  deployed,
  httpUrl,
  onLogs,
  path,
}: {
  canEdit: boolean;
  deployed: FunctionDeployment;
  httpUrl: string | null;
  onLogs: (name: string) => void;
  path: string;
}) {
  const [search, setSearch] = useState("");
  const [running, setRunning] = useState<DeployedFunction | null>(null);
  const wanted = search.trim().toLowerCase();
  const listed = deployed.functions.filter((one) =>
    one.name.toLowerCase().includes(wanted),
  );
  return (
    <>
      <DashCard>
        <DashCardHeader
          action={
            <input
              aria-label="Search functions"
              className={cn(DASH_FIELD, "h-8 w-44 border px-2.5 outline-none")}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search"
              value={search}
            />
          }
          className="flex-wrap"
          description={`Deployed ${relativeTime(deployed.at)}${deployed.by ? ` by ${deployed.by}` : ""}`}
          icon={LiveSquareFunction}
          title="Running now"
        />
        {listed.length ? (
          <ul className="mt-4 divide-y divide-border/60 border-t border-border/60">
            {listed.map((one) => (
              <li
                className="flex flex-wrap items-center gap-x-4 gap-y-1 px-5 py-2.5"
                key={one.name}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-geist-mono text-[13px]">
                    {one.name}
                    <span className="text-muted-foreground">
                      ({argsLine(one.args)})
                    </span>
                  </p>
                  <p className="text-[11.5px] text-muted-foreground capitalize">
                    {one.kind}
                    {one.public ? null : (
                      <span className="normal-case">
                        {" "}
                        · internal, pages can't call it
                      </span>
                    )}
                  </p>
                </div>
                <Button
                  onClick={() => onLogs(one.name)}
                  size="xs"
                  type="button"
                  variant="quiet"
                >
                  Logs
                </Button>
                {canEdit ? (
                  <Button
                    aria-label={`Run ${one.name}`}
                    onClick={() => setRunning(one)}
                    size="xs"
                    type="button"
                    variant="raised"
                  >
                    <Play />
                    Run
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="p-5 text-[13px] text-muted-foreground">
            {wanted ? "No functions match." : "This deployment has none."}
          </p>
        )}
      </DashCard>
      {deployed.routes.length && httpUrl ? (
        <DashCard>
          <DashCardHeader
            description="Made with http(), for webhooks and other services."
            icon={LiveGlobe}
            title="Addresses"
          />
          <ul className="mt-4 divide-y divide-border/60 border-t border-border/60">
            {deployed.routes.map(({ method, path: route }) => (
              <li
                className="flex min-w-0 items-center gap-3 px-5 py-2"
                key={`${method} ${route}`}
              >
                <span className="w-14 shrink-0 font-geist-mono text-[11.5px] text-muted-foreground">
                  {method}
                </span>
                <span className="min-w-0 flex-1 truncate font-geist-mono text-[12.5px]">
                  {httpUrl}
                  {route}
                </span>
                <CopyButton className="shrink-0" text={`${httpUrl}${route}`} />
              </li>
            ))}
          </ul>
        </DashCard>
      ) : null}
      {running ? (
        <RunFunctionSheet
          key={running.name}
          onClose={() => setRunning(null)}
          path={path}
          which={running}
        />
      ) : null}
    </>
  );
}
