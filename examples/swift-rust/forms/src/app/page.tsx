"use bun";

import { useActionData } from "swift-rust/router";
import { notes } from "@/lib/notes";
import type action from "./action";

export default function NotesPage() {
  const result = useActionData<typeof action>();
  return (
    <main>
      <h1>Notes</h1>
      <form method="post">
        <input name="text" placeholder="A new note" />
        <button type="submit">Add</button>
      </form>
      {result && "error" in result ? <p role="alert">{result.error}</p> : null}
      {result && "added" in result ? <p>Added “{result.added}”.</p> : null}
      <ul>
        {notes.map((note) => (
          <li key={note.id}>{note.text}</li>
        ))}
      </ul>
      {notes.length === 0 ? <p>No notes yet.</p> : null}
    </main>
  );
}
