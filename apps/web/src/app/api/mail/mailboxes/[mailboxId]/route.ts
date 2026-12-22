import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { updateMailboxSchema } from "@/lib/schemas/mail-resource.schemas";
import {
  deleteMailbox,
  updateMailbox,
} from "@/lib/services/mail-resource.service";
import {
  connectProject,
  disconnectMail,
} from "@/lib/services/project-connections.service";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ mailboxId: string }> },
) {
  try {
    const input = await parseBody(request, updateMailboxSchema);
    const { mailboxId } = await params;
    const userId = await requireUserId();
    const { leftProjectId, mailbox } = await updateMailbox(
      userId,
      mailboxId,
      input,
    );
    if (leftProjectId) {
      await disconnectMail(userId, leftProjectId, mailbox.address);
    }
    return ok({
      ...mailbox,
      connections:
        input.connect && input.projectId
          ? await connectProject(userId, input.projectId, { mail: "mailbox" })
          : null,
    });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ mailboxId: string }> },
) {
  try {
    const { mailboxId } = await params;
    await deleteMailbox(await requireUserId(), mailboxId);
    return ok({ success: true });
  } catch (error) {
    return fail(error);
  }
}
