import { UnauthorizedError } from "@multivrs/error-utils";
import { fail, ok } from "@/lib/api/respond";
import { hashApiToken, isApiToken } from "@/lib/api/api-token";
import { prisma } from "@/lib/prisma";

export async function DELETE(request: Request) {
  try {
    const authorization = request.headers.get("authorization");
    const token = authorization?.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : "";
    if (!isApiToken(token)) throw new UnauthorizedError();
    const result = await prisma.apiToken.deleteMany({
      where: { tokenHash: hashApiToken(token) },
    });
    if (result.count !== 1) throw new UnauthorizedError();
    return ok({ revoked: true });
  } catch (error) {
    return fail(error);
  }
}
