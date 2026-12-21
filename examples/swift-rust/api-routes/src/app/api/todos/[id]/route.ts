import type { RouteHandler } from "swift-rust/router";
import { todos } from "@/lib/todos";

const find = (id: string) => todos.find((todo) => todo.id === Number(id));

// GET /api/todos/1
export const GET: RouteHandler<{ id: string }> = ({ params }) => {
  const todo = find(params.id);
  return todo ? Response.json(todo) : Response.json({ error: "not found" }, { status: 404 });
};

// PATCH /api/todos/1 with {"done": true}
export const PATCH: RouteHandler<{ id: string }> = ({ params, body }) => {
  const todo = find(params.id);
  if (!todo) return Response.json({ error: "not found" }, { status: 404 });
  const done = (body as { done?: unknown } | null)?.done;
  if (typeof done === "boolean") todo.done = done;
  return Response.json(todo);
};

// DELETE /api/todos/1
export const DELETE: RouteHandler<{ id: string }> = ({ params }) => {
  const index = todos.findIndex((todo) => todo.id === Number(params.id));
  if (index === -1) return Response.json({ error: "not found" }, { status: 404 });
  todos.splice(index, 1);
  return new Response(null, { status: 204 });
};
