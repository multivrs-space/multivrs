import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { createAuthAppSchema } from "@/lib/schemas/auth-app.schemas";
import { createAuthApp } from "@/lib/services/auth-app.service";
import { connectProject } from "@/lib/services/project-connections.service";

export async function POST(request: NextRequest) {
  try {
    const userId = await requireUserId();
    const input = await parseBody(request, createAuthAppSchema);
    const created = await createAuthApp(userId, input);
    // Asking for its variables is how the form says to connect it.
    if (input.projectId && input.saveVariables) {
      await connectProject(userId, input.projectId, {
        authAppId: created.production.id,
      });
    }
    return ok(created, 201);
  } catch (error) {
    return fail(error);
  }
}
