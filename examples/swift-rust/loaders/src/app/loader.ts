import type { LoaderContext } from "swift-rust/router";
import { listBooks } from "@/lib/books";

// Runs on the server before the page renders. ?q= filters by title.
export default async function loader(ctx: LoaderContext) {
  const query = String(ctx.searchParams.q ?? "").toLowerCase();
  const books = await listBooks();
  return { query, books: books.filter((book) => book.title.toLowerCase().includes(query)) };
}
