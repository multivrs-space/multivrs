import { isAuthDomain, serveAuthDomain } from "./auth-domain";
import { platformError } from "./error-page";
import { handleRealtime } from "./realtime";
import { ResolutionNotFoundError } from "./resolution-cache";
import { processRevalidation, serveDeployment } from "./serve";
import { recordRequest } from "./telemetry";
import type { Env, RevalidationMessage } from "./types";
import {
  dispatchScheduledWorkflows,
  handleWorkflowControl,
  sampleDatabaseUsage,
} from "./workflow-control";

export { CacheCoordinator } from "./cache-coordinator";
export { MultivrsWorkflow } from "./platform-workflow";
export { RealtimeHub } from "./realtime-hub";

export default {
  async fetch(request: Request, env: Env, context: ExecutionContext): Promise<Response> {
    const startedAt = Date.now();
    try {
      const controlResponse = await handleWorkflowControl(request, env);
      if (controlResponse) return controlResponse;
      const realtimeResponse = await handleRealtime(request, env);
      if (realtimeResponse) return realtimeResponse;
      if (isAuthDomain(request)) {
        const signIn = await serveAuthDomain(request, env);
        if (signIn) return signIn;
      }
      const served = await serveDeployment(request, env, context);
      if (served.analyticsEnabled) {
        recordRequest(
          env,
          request,
          served.projectId,
          served.deploymentId,
          served.response,
          Date.now() - startedAt,
        );
      }
      return served.response;
    } catch (error: unknown) {
      const notFound = error instanceof ResolutionNotFoundError;
      if (notFound && !request.bodyUsed) {
        const signIn = await serveAuthDomain(request, env).catch(() => null);
        if (signIn) return signIn;
      }
      if (!notFound) console.error("deployment resolution failed", error);
      const response = platformError(
        request,
        notFound ? "DEPLOYMENT_NOT_FOUND" : "DEPLOYMENT_UNAVAILABLE",
      );
      recordRequest(env, request, "unresolved", "unresolved", response, Date.now() - startedAt);
      return response;
    }
  },
  async scheduled(controller: ScheduledController, env: Env, context: ExecutionContext) {
    context.waitUntil(dispatchScheduledWorkflows(env));
    // Once an hour: measure databases and hold them to their storage limits.
    if (new Date(controller.scheduledTime).getUTCMinutes() === 5) {
      context.waitUntil(sampleDatabaseUsage(env));
    }
  },
  async queue(
    batch: MessageBatch<RevalidationMessage>,
    env: Env,
    context: ExecutionContext,
  ): Promise<void> {
    for (const message of batch.messages) {
      try {
        await processRevalidation(message.body, env, context);
        message.ack();
      } catch (error) {
        // biome-ignore lint/suspicious/noConsole: Worker logs are required for failed queue observability.
        console.error(
          JSON.stringify({
            error: error instanceof Error ? error.message : String(error),
            event: "revalidation_failed",
            messageId: message.id,
            projectId: message.body.projectId,
          }),
        );
        message.retry({ delaySeconds: Math.min(300, 2 ** message.attempts) });
      }
    }
  },
} satisfies ExportedHandler<Env, RevalidationMessage>;
