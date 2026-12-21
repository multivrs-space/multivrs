import type { RouteHandler } from "swift-rust/router";
import { todos } from "@/lib/todos";

// GET /api/todos
export const GET: RouteHandler = () => Response.json(todos);

// POST /api/todos with {"title": "..."}. `body` is the request body, already
// parsed from JSON.
export const POST: RouteHandler = ({ body }) => {
  const title = (body as { title?: unknown } | null)?.title;
  if (typeof title !== "string" || !title.trim()) {
    return Response.json({ error: "title is required" }, { status: 400 });
  }
  const todo = { id: Date.now(), title: title.trim(), done: false };
  todos.push(todo);
  return Response.json(todo, { status: 201 });
};
