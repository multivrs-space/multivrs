"use client";

import { deploymentSchema } from "@multivrs/client";
import { ArrowUpRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { responseError } from "@/components/ConfirmDialog";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import { DASH_DIALOG, DASH_FIELD } from "@/components/dashboard/menu";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { LiveGitBranch, LiveRocket } from "@/components/icons/animated";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { GitHubMark } from "@/features/dashboard/components/GitHubMark";
import { warmBuildMachine } from "@/features/dashboard/lib/build-warmup.client";
import { readableError } from "@/lib/api/request.client";
import {
  type DeploymentTargetChoice,
  deploymentRefBody,
  githubRepository,
  type NewDeploymentOptions,
  parseDeploymentRef,
  suggestedTarget,
} from "@/lib/deployments/new-deployment";
import { cn } from "@/lib/utils";

/**
 * Pick what to build (a branch's newest commit, or one commit by SHA or
 * GitHub link) and where it goes, then follow the new deployment.
 */
export function NewDeploymentDialog({
  open,
  onOpenChange,
  options,
  deploymentsHref,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  options: NewDeploymentOptions;
  /** Where this project's deployments live, e.g. /acme/site/deployments. */
  deploymentsHref: string;
}) {
  const router = useRouter();
  const [value, setValue] = useState(options.defaultBranch);
  // Follows the branch until it's picked by hand.
  const [chosenTarget, setChosenTarget] =
    useState<DeploymentTargetChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = parseDeploymentRef(value, options.repositoryUrl);
  const deployable = ref && ref.kind !== "invalid" ? ref : null;
  const target =
    chosenTarget ??
    suggestedTarget(
      deployable?.kind === "branch" ? deployable.branch : "",
      options.defaultBranch,
    );
  const repository =
    githubRepository(options.repositoryUrl) ?? options.repositoryUrl;
  const label = !deployable
    ? null
    : deployable.kind === "branch"
      ? deployable.branch
      : deployable.commitSha.slice(0, 7);

  // Opening the dialog starts the machine, so the build skips the boot.
  useEffect(() => {
    if (open) warmBuildMachine({ projectId: options.projectId });
  }, [open, options.projectId]);

  async function deploy(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deployable || busy) return;
    setBusy(true);
    try {
      const response = await fetch(
        `/api/projects/${options.projectId}/deployments`,
        {
          body: JSON.stringify({
            ...deploymentRefBody(deployable),
            repoUrl: options.repositoryUrl,
            target,
          }),
          headers: { "content-type": "application/json" },
          method: "POST",
        },
      );
      if (!response.ok) {
        throw new Error(
          await responseError(response, "The deployment didn't start"),
        );
      }
      const deployment = deploymentSchema.parse(await response.json());
      toast.success(`Deploying ${label}`);
      onOpenChange(false);
      router.push(`${deploymentsHref}/${deployment.id}`);
    } catch (error) {
      toast.error(readableError(error, "The deployment didn't start"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className={DASH_DIALOG}>
        <form className="grid gap-5" onSubmit={deploy}>
          <DashDialogHeader
            description="Deploy a branch's newest commit, one exact commit, or a GitHub link to either, with the project's build settings."
            icon={LiveRocket}
            title="New deployment"
          />
          <a
            className="group flex min-w-0 items-center gap-3 rounded-tile border border-border/60 px-3.5 py-3 transition-colors hover:border-border"
            href={options.repositoryUrl}
            rel="noreferrer"
            target="_blank"
          >
            <GitHubMark className="size-6 shrink-0" />
            <span className="grid min-w-0 flex-1">
              <span className="truncate text-[13px] font-medium text-foreground">
                {repository}
              </span>
              <span className="truncate text-[12px] text-muted-foreground">
                Pushes to {options.defaultBranch} go to production
              </span>
            </span>
            <ArrowUpRight className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
          </a>
          <div className="grid gap-2">
            <Label className="text-xs" htmlFor="new-deployment-ref">
              Branch, commit or URL
            </Label>
            <Input
              aria-invalid={ref?.kind === "invalid"}
              autoComplete="off"
              className={`${DASH_FIELD} font-geist-mono`}
              id="new-deployment-ref"
              onChange={(event) => {
                setValue(event.target.value);
                setChosenTarget(null);
              }}
              placeholder={`${options.defaultBranch}, a commit SHA, or a GitHub link`}
              required
              spellCheck={false}
              value={value}
            />
            {options.branches.length > 0 ? (
              <fieldset className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
                <legend className="sr-only">Recent branches</legend>
                {options.branches.map((name) => {
                  const picked =
                    deployable?.kind === "branch" && deployable.branch === name;
                  return (
                    <button
                      aria-pressed={picked}
                      className={cn(
                        "flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 font-geist-mono text-[12px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        picked
                          ? "border-primary/50 bg-primary/10 text-foreground"
                          : "border-border/60 text-muted-foreground hover:border-border hover:text-foreground",
                      )}
                      data-icon-trigger
                      key={name}
                      onClick={() => {
                        setValue(name);
                        setChosenTarget(null);
                      }}
                      type="button"
                    >
                      <LiveGitBranch className="size-3.5" strokeWidth={1.75} />
                      {name}
                    </button>
                  );
                })}
              </fieldset>
            ) : null}
            {ref?.kind === "invalid" ? (
              <p className="text-[12px] text-destructive">{ref.message}</p>
            ) : deployable ? (
              <p className="text-[12px] text-muted-foreground">
                {deployable.kind === "branch"
                  ? `Builds the newest commit on ${deployable.branch}.`
                  : `Builds commit ${deployable.commitSha.slice(0, 7)}.`}
              </p>
            ) : null}
          </div>
          <div className="grid gap-2">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium">Deploy to</span>
              <SegmentedControl
                aria-label="Deploy to"
                onChange={setChosenTarget}
                options={[
                  { label: "Production", value: "production" },
                  { label: "Preview", value: "preview" },
                ]}
                value={target}
              />
            </div>
            <p className="text-[12px] text-muted-foreground">
              {target === "production"
                ? "Serves it on the project's domains once it's ready."
                : "Gets its own address; production stays as it is."}
            </p>
          </div>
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
              disabled={busy || !deployable}
              size="sm"
              type="submit"
              variant="hero"
            >
              {busy
                ? "Starting…"
                : target === "production"
                  ? "Deploy to production"
                  : "Create preview deployment"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
