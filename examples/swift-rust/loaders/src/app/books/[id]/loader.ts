import { type LoaderContext, notFound } from "swift-rust/router";
import { findBook } from "@/lib/books";

export default async function loader(ctx: LoaderContext<{ id: string }>) {
  const book = await findBook(ctx.params.id);
  if (!book) notFound();
  return { book };
}
