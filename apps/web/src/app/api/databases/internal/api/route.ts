import { NotFoundError } from "@multivrs/error-utils";
import type { NextRequest } from "next/server";
import { requireInternalWorkflowRequest } from "@/lib/api/internal-workflow-auth";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { apiKeyLookupSchema } from "@/lib/schemas/database-api.schemas";
import { databaseByApiKey } from "@/lib/services/project-database-api.service";

/** Asked by the database API service: which database does a key open? */
export async function POST(request: NextRequest) {
  try {
    requireInternalWorkflowRequest(request);
    const { key } = await parseBody(request, apiKeyLookupSchema);
    const found = await databaseByApiKey(key);
    if (!found) throw new NotFoundError("No database has that key");
    return ok(found);
  } catch (error) {
    return fail(error);
  }
}
