"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { readableError, requestOk } from "@/lib/api/request.client";
import { authClient } from "@/lib/auth-client";
import {
  type AutoDeployState,
  GITHUB_HOOK_SCOPE,
} from "@/lib/github/auto-deploy";

/** Set on the way back from GitHub, so the webhook goes on without another click. */
const RETURN_PARAM = "autoDeploy";

/** Whether pushes deploy the project, turning it on, and granting GitHub access. */
export function useAutoDeploy(projectId: string, repositoryUrl: string | null) {
  const [state, setState] = useState<AutoDeployState | null>(null);
  const [busy, setBusy] = useState(false);
  const endpoint = `/api/projects/${projectId}/auto-deploy`;

  const enable = useCallback(() => {
    setBusy(true);
    return requestOk(endpoint, { method: "POST" }, "Auto deploy failed")
      .then((response) => response.json() as Promise<AutoDeployState>)
      .then((next) => {
        setState(next);
        if (next.status === "on")
          toast.success(`Pushes to ${next.repository} now deploy`);
      })
      .catch((error: unknown) =>
        toast.error(readableError(error, "Auto deploy failed")),
      )
      .finally(() => setBusy(false));
  }, [endpoint]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read when the saved repository changes
  useEffect(() => {
    let cancelled = false;
    const url = new URL(window.location.href);
    const returning = url.searchParams.get(RETURN_PARAM) === "enable";
    if (returning) {
      url.searchParams.delete(RETURN_PARAM);
      window.history.replaceState(null, "", url);
      document
        .getElementById("auto-deploy")
        ?.scrollIntoView({ block: "center" });
    }
    void requestOk(endpoint, { method: "GET" }, "Auto deploy status failed")
      .then((response) => response.json() as Promise<AutoDeployState>)
      .then((next) => {
        if (cancelled) return;
        setState(next);
        if (returning && next.status === "off") void enable();
      })
      .catch(() => {
        if (!cancelled) setState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint, enable, repositoryUrl]);

  /** Send the user to GitHub to grant webhook access, then come back and turn it on. */
  function grantAccess() {
    setBusy(true);
    // Only the path and our flag: the auth server refuses a relative return
    // address with a #fragment or other characters in its query.
    void authClient
      .linkSocial({
        callbackURL: `${window.location.pathname}?${RETURN_PARAM}=enable`,
        provider: "github",
        scopes: [GITHUB_HOOK_SCOPE],
      })
      .then((result) => {
        if (result.error) {
          toast.error(result.error.message ?? "Could not reach GitHub.");
          setBusy(false);
        }
      })
      .catch(() => {
        toast.error("Could not reach GitHub.");
        setBusy(false);
      });
  }

  return { busy, enable, grantAccess, state };
}
