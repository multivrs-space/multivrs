import { expect, test } from "bun:test";
import type { Listable } from "@multivrs/data";
import { Window } from "happy-dom";
import { act } from "react";
import { type ListResult, useList } from "../src/data";

test("useList grows a page at a time and keeps what's shown", async () => {
  const window = new Window();
  Object.assign(globalThis, { document: window.document, IS_REACT_ACT_ENVIRONMENT: true, window });
  const { createRoot } = await import("react-dom/client");
  const all = [1, 2, 3, 4, 5];
  const asked = new Map<number, (rows: number[]) => void>();
  const first = (limit: number): Listable<number> => ({
    key: `numbers ${limit}`,
    limit: first,
    live(onRows) {
      asked.set(limit, onRows);
      return { preview: (saving) => saving, stop: () => asked.delete(limit) };
    },
  });
  const answer = () =>
    act(async () => {
      for (const [limit, tell] of asked) tell(all.slice(0, limit));
    });
  let now = {} as ListResult<number>;
  function Page() {
    now = useList(first(0), { size: 2 });
    return null;
  }
  const root = createRoot(window.document.createElement("div") as unknown as Element);
  await act(async () => root.render(<Page />));
  expect(now).toMatchObject({ hasMore: false, loading: true, rows: null });
  await answer();
  expect(now).toMatchObject({ hasMore: true, loading: false, rows: [1, 2] });
  await act(async () => now.more());
  expect(now).toMatchObject({ loading: true, rows: [1, 2] });
  await answer();
  expect(now).toMatchObject({ hasMore: true, loading: false, rows: [1, 2, 3, 4] });
  expect([...asked.keys()]).toEqual([5]);
  await act(async () => root.unmount());
  expect(asked.size).toBe(0);
});
