export interface Todo {
  id: number;
  title: string;
  done: boolean;
}

// Kept in memory for the example; use your database in a real app. It lives
// on globalThis so every route shares one list while the dev server reloads.
const store = globalThis as { todos?: Todo[] };
store.todos ??= [{ id: 1, title: "Try the API", done: false }];
export const todos: Todo[] = store.todos;
