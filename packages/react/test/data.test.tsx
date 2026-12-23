import { expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { MultivrsProvider } from "../src";
import { type Data, useData, useLive } from "../src/data";

test("components share one database client, and with it one live connection", () => {
  const seen: Data[] = [];
  function Notes() {
    const data = useData();
    seen.push(data);
    const { rows } = useLive(data.table("notes").limit(20));
    return <p>{rows ? "shown" : "loading"}</p>;
  }
  const page = () =>
    renderToString(
      <MultivrsProvider data={{ url: "https://db.example.test", key: "pk_test" }}>
        <Notes />
        <Notes />
      </MultivrsProvider>,
    );
  expect(page()).toContain("loading");
  expect(seen[0]).toBe(seen[1] as Data);
  // Someone else's page on the same server never gets that client.
  page();
  expect(seen[2]).not.toBe(seen[0] as Data);
});
