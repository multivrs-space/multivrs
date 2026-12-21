import type { ActionContext } from "swift-rust/router";
import { notes } from "@/lib/notes";

// Runs on the server when this page's form is posted, before the page renders.
// What it returns reaches the page through useActionData().
export default async function action(ctx: ActionContext) {
  const form = await ctx.formData();
  const text = String(form.get("text") ?? "").trim();
  if (!text) return { error: "Write something first." };
  if (text.length > 200) return { error: "Keep it under 200 characters." };
  notes.unshift({ id: crypto.randomUUID(), text });
  return { added: text };
}
