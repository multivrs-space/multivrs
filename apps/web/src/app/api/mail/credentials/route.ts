import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { createMailCredentialSchema } from "@/lib/schemas/mail-resource.schemas";
import { createCredential } from "@/lib/services/mail-resource.service";
import { saveKeyToProject } from "@/lib/services/project-connections.service";

export async function POST(request: Request) {
  try {
    const userId = await requireUserId();
    const { connect, ...input } = await parseBody(
      request,
      createMailCredentialSchema,
    );
    const created = await createCredential(userId, input);
    const savedToProject =
      connect &&
      input.projectId &&
      input.kind === "api" &&
      input.mode === "live"
        ? await saveKeyToProject(
            userId,
            input.projectId,
            "mail",
            created.secret,
          )
        : false;
    return ok({ ...created, savedToProject }, 201);
  } catch (error) {
    return fail(error);
  }
}
