import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { updateMailDomainSchema } from "@/lib/schemas/mail-resource.schemas";
import {
  deleteMailDomain,
  moveMailDomain,
} from "@/lib/services/mail-domain.service";
import {
  connectProject,
  disconnectMail,
} from "@/lib/services/project-connections.service";

/** Change its project, and connect it there if they want. */
export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ domainId: string }> },
) {
  try {
    const userId = await requireUserId();
    const { domainId } = await params;
    const { connect, projectId } = await parseBody(
      request,
      updateMailDomainSchema,
    );
    const { domain, leftProjectId } = await moveMailDomain(
      userId,
      domainId,
      projectId,
    );
    if (leftProjectId) {
      await disconnectMail(userId, leftProjectId, `@${domain}`);
    }
    return ok({
      connections:
        connect && projectId
          ? await connectProject(userId, projectId, { mail: "domain" })
          : null,
    });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ domainId: string }> },
) {
  try {
    const { domainId } = await params;
    await deleteMailDomain(await requireUserId(), domainId);
    return ok({ success: true });
  } catch (error) {
    return fail(error);
  }
}
