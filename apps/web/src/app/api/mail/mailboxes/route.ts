import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { createMailboxSchema } from "@/lib/schemas/mail-resource.schemas";
import { createMailbox } from "@/lib/services/mail-resource.service";
import { connectProject } from "@/lib/services/project-connections.service";

export async function POST(request: Request) {
  try {
    const { connect, ...input } = await parseBody(request, createMailboxSchema);
    const userId = await requireUserId();
    const mailbox = await createMailbox(userId, input);
    if (connect && input.projectId) {
      await connectProject(userId, input.projectId, { mail: "mailbox" });
    }
    return ok(mailbox, 201);
  } catch (error) {
    return fail(error);
  }
}
