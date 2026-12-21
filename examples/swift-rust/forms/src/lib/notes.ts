export interface Note {
  id: string;
  text: string;
}

// Kept in memory for the example; use your database in a real app. It lives
// on globalThis so the page and the action share one list while the dev
// server reloads.
const store = globalThis as { notes?: Note[] };
store.notes ??= [];
export const notes: Note[] = store.notes;
