import { expect, test } from "bun:test";
import type { Listable } from "@multivrs/data";
import { listStore } from "../src/stores";

/** A question about the first `limit` of these, and a way to change them. */
function rowsOf(name: string, all: number[]) {
  const asked = new Map<number, (rows: number[]) => void>();
  const first = (limit: number): Listable<number> => ({
    key: `${name} ${limit}`,
    limit: first,
    live(onRows) {
      asked.set(limit, onRows);
      return { preview: (saving) => saving, stop: () => asked.delete(limit) };
    },
  });
  const answer = () => {
    for (const [limit, tell] of asked) tell(all.slice(0, limit));
  };
  return { answer, asked, query: first(0) };
}

test("a list grows a page at a time and never loses what's shown", () => {
  const all = [1, 2, 3, 4, 5];
  const { answer, asked, query } = rowsOf("a", all);
  const list = listStore<number>({ size: 2 });
  list.watch(query);
  expect(list.state()).toMatchObject({ hasMore: false, loading: true, rows: null });
  answer();
  expect(list.state()).toMatchObject({ hasMore: true, loading: false, rows: [1, 2] });

  list.more();
  // The first page stays there while the second is on its way.
  expect(list.state()).toMatchObject({ loading: true, rows: [1, 2] });
  answer();
  expect(list.state()).toMatchObject({ hasMore: true, rows: [1, 2, 3, 4] });
  // Only one question is being watched, so a new row can't be shown twice.
  expect([...asked.keys()]).toEqual([5]);
  all.unshift(0);
  answer();
  expect(list.state().rows).toEqual([0, 1, 2, 3]);

  list.more();
  answer();
  expect(list.state()).toMatchObject({ hasMore: false, rows: [0, 1, 2, 3, 4, 5] });
  const other = rowsOf("b", [9]);
  list.watch(other.query);
  expect(list.state()).toMatchObject({ hasMore: false, rows: null });
  other.answer();
  expect(list.state()).toMatchObject({ hasMore: false, rows: [9] });
  list.stop();
  expect(other.asked.size).toBe(0);
});
