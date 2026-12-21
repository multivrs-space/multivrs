import { requireInternalWorkflowRequest } from "@/lib/api/internal-workflow-auth";
import { fail, ok } from "@/lib/api/respond";
import { billHeldUsage } from "@/lib/services/account-held-usage.service";
import { sampleDatabaseUsage } from "@/lib/services/project-database-usage.service";

/** Called hourly by the platform's scheduler. */
export async function POST(request: Request) {
  try {
    requireInternalWorkflowRequest(request);
    const databases = await sampleDatabaseUsage();
    return ok({ ...databases, held: await billHeldUsage() });
  } catch (error) {
    return fail(error);
  }
}
