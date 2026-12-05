"use client";

import { deploymentSchema } from "@multivrs/client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { responseError } from "@/components/ConfirmDialog";
import { DashDialogHeader } from "@/components/dashboard/DashDialogHeader";
import {
  DASH_DIALOG,
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import { LiveRocket } from "@/components/icons/animated";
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
        <form className="grid gap-6" onSubmit={deploy}>
          <DashDialogHeader
            description="Builds a branch's newest commit, or one exact commit, with the project's build settings."
            icon={LiveRocket}
            title="New deployment"
          />
          <a
            className="flex min-w-0 items-center gap-2 rounded-tile border border-border/60 px-3 py-2 text-[12.5px] text-muted-foreground transition-colors hover:text-foreground"
            href={options.repositoryUrl}
            rel="noreferrer"
            target="_blank"
          >
            <GitHubMark className="size-3.5 shrink-0" />
            <span className="shrink-0">From</span>
            <span className="truncate font-geist-mono text-foreground">
              github.com/{repository}
            </span>
          </a>
          <div className="grid gap-4">
            <div className="grid gap-1.5">
              <Label className="text-xs" htmlFor="new-deployment-ref">
                Branch, commit or GitHub link
              </Label>
              <Input
                aria-invalid={ref?.kind === "invalid"}
                autoComplete="off"
                className={`${DASH_FIELD} font-geist-mono`}
                id="new-deployment-ref"
                list="new-deployment-branches"
                onChange={(event) => setValue(event.target.value)}
                placeholder={`${options.defaultBranch}, a commit SHA, or a link to either`}
                required
                spellCheck={false}
                value={value}
              />
              <datalist id="new-deployment-branches">
                {options.branches.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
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
            <div className="grid gap-1.5">
              <Label className="text-xs">Deploy to</Label>
              <Select
                onValueChange={(value) =>
                  setChosenTarget(value as DeploymentTargetChoice)
                }
                value={target}
              >
                <SelectTrigger
                  aria-label="Deploy to"
                  className={`${DASH_FIELD} w-full`}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className={DASH_MENU}>
                  <SelectItem className={DASH_MENU_ITEM} value="production">
                    Production
                  </SelectItem>
                  <SelectItem className={DASH_MENU_ITEM} value="preview">
                    Preview
                  </SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[12px] text-muted-foreground">
                {target === "production"
                  ? "Production serves it on the project's address once it's ready."
                  : "A preview gets its own address; production stays as it is."}
              </p>
            </div>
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
              {busy ? "Starting…" : "Deploy"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
