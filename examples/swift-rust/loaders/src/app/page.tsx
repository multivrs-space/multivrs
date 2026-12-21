"use bun";

import { Link } from "swift-rust/link";
import { useLoaderData } from "swift-rust/router";
import type loader from "./loader";

export default function BooksPage() {
  const { query, books } = useLoaderData<typeof loader>();
  return (
    <main>
      <h1>Books</h1>
      <form>
        <input name="q" defaultValue={query} placeholder="Filter by title" />
        <button type="submit">Filter</button>
      </form>
      <ul>
        {books.map((book) => (
          <li key={book.id}>
            <Link href={`/books/${book.id}`}>{book.title}</Link>
          </li>
        ))}
      </ul>
      {books.length === 0 ? <p>No books match.</p> : null}
    </main>
  );
}
