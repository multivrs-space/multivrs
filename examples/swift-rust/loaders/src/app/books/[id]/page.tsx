"use bun";

import { useLoaderData } from "swift-rust/router";
import type loader from "./loader";

export default function BookPage() {
  const { book } = useLoaderData<typeof loader>();
  return (
    <main>
      <h1>{book.title}</h1>
      <p>
        {book.author}, {book.year}
      </p>
    </main>
  );
}
