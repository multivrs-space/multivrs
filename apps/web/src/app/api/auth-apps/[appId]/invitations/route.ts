import type { NextRequest } from "next/server";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import {
  authAppIdSchema,
  authInvitationSearchSchema,
  inviteAuthUsersSchema,
} from "@/lib/schemas/auth-app.schemas";
import {
  inviteAuthUsers,
  listAuthInvitations,
} from "@/lib/services/auth-app.service";

interface RouteParams {
  params: Promise<{ appId: string }>;
}

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    const search = authInvitationSearchSchema.parse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    return ok(await listAuthInvitations(userId, appId, search));
  } catch (error) {
    return fail(error);
  }
}

/** Invite people, or let them off the waitlist. */
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const appId = authAppIdSchema.parse((await params).appId);
    const { emails } = inviteAuthUsersSchema.parse(await request.json());
    return ok(await inviteAuthUsers(userId, appId, emails));
  } catch (error) {
    return fail(error);
  }
}
