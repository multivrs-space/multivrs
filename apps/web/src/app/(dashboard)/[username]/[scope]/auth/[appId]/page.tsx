import { NotFoundError } from "@multivrs/error-utils";
import { notFound } from "next/navigation";
import { AuthAppDetailPage } from "@/features/dashboard/components/auth-apps/AuthAppDetailPage";
import {
  AUTH_READ_ONLY_VIEWS,
  AUTH_VIEWS,
} from "@/features/dashboard/constants/auth-navigation";
import { getServerSession } from "@/lib/auth/session";
import { authAppIdSchema } from "@/lib/schemas/auth-app.schemas";
import { getAuthApp } from "@/lib/services/auth-app.service";
import { domainProjectOptions } from "@/lib/services/domain.service";

export default async function AuthAppPage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string; scope: string; appId: string }>;
  searchParams: Promise<{ view?: string }>;
}) {
  const session = await getServerSession();
  if (!session) notFound();
  const { username, scope, appId } = await params;
  const { view } = await searchParams;
  const id = authAppIdSchema.safeParse(appId);
  if (!id.success) notFound();
  let app: Awaited<ReturnType<typeof getAuthApp>>;
  try {
    app = await getAuthApp(session.user.id, id.data);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const requested = AUTH_VIEWS.find((option) => option === view) ?? "overview";
  const shown =
    app.canEdit || AUTH_READ_ONLY_VIEWS.includes(requested)
      ? requested
      : "overview";
  return (
    <AuthAppDetailPage
      app={app}
      backHref={`/${username}/${scope}/auth`}
      projects={
        shown === "settings"
          ? await domainProjectOptions(session.user.id, username)
          : []
      }
      view={shown}
    />
  );
}
