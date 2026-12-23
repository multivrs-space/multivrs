import type { NextRequest } from "next/server";
import { parseBody } from "@/lib/api/parse-body";
import { fail, ok } from "@/lib/api/respond";
import { requireUserId } from "@/lib/api/session";
import { databaseIdSchema } from "@/lib/schemas/database.schemas";
import {
  deleteFunctionVariableSchema,
  setFunctionVariableSchema,
} from "@/lib/schemas/database-functions.schemas";
import {
  askDatabaseFunctions,
  getFunctionVariables,
} from "@/lib/services/project-database-functions.service";

interface RouteParams {
  params: Promise<{ databaseId: string }>;
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    return ok(await getFunctionVariables(userId, id));
  } catch (error) {
    return fail(error);
  }
}

export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    const { name, value } = await parseBody(request, setFunctionVariableSchema);
    await askDatabaseFunctions(userId, id, "PUT", `/variables/${name}`, {
      value,
    });
    return ok({ name });
  } catch (error) {
    return fail(error);
  }
}

export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const userId = await requireUserId();
    const id = databaseIdSchema.parse((await params).databaseId);
    const { name } = await parseBody(request, deleteFunctionVariableSchema);
    await askDatabaseFunctions(userId, id, "DELETE", `/variables/${name}`);
    return ok({ name });
  } catch (error) {
    return fail(error);
  }
}
