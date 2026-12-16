import { NotFoundError } from "@multivrs/error-utils";
import { notFound } from "next/navigation";
import { DatabaseDetailPage } from "@/features/dashboard/components/databases/DatabaseDetailPage";
import { DATABASE_VIEWS } from "@/features/dashboard/constants/database-navigation";
import { getServerSession } from "@/lib/auth/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import { getDatabaseDetail } from "@/lib/services/project-database.service";

export default async function DatabasePage({
  params,
  searchParams,
}: {
  params: Promise<{ username: string; scope: string; databaseId: string }>;
  searchParams: Promise<{ view?: string; table?: string }>;
}) {
  const session = await getServerSession();
  if (!session) notFound();
  const { username, scope, databaseId } = await params;
  const { view, table } = await searchParams;
  const id = databaseIdSchema.safeParse(databaseId);
  if (!id.success) notFound();
  let database: Awaited<ReturnType<typeof getDatabaseDetail>>;
  try {
    database = await getDatabaseDetail(session.user.id, id.data);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const requested =
    DATABASE_VIEWS.find((option) => option === view) ?? "overview";
  return (
    <DatabaseDetailPage
      backHref={`/${username}/${scope}/databases`}
      database={database}
      initialTable={table ?? null}
      view={
        // SQL and Settings change things; viewers get the read-only tabs.
        !database.canEdit && (requested === "sql" || requested === "settings")
          ? "overview"
          : requested
      }
    />
  );
}
