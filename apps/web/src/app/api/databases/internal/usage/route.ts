import { requireInternalWorkflowRequest } from "@/lib/api/internal-workflow-auth";
import { fail, ok } from "@/lib/api/respond";
import { sampleDatabaseUsage } from "@/lib/services/project-database-usage.service";

/** Called hourly by the platform's scheduler. */
export async function POST(request: Request) {
  try {
    requireInternalWorkflowRequest(request);
    return ok(await sampleDatabaseUsage());
  } catch (error) {
    return fail(error);
  }
}
