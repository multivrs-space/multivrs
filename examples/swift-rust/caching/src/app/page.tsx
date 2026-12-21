"use bun";

import { useLoaderData } from "swift-rust/router";
import type loader from "./loader";

export default function RatesPage() {
  const { rates, renderedAt } = useLoaderData<typeof loader>();
  return (
    <main>
      <h1>Exchange rate</h1>
      <p>
        1 USD = <strong>{rates.usdToEur}</strong> EUR
      </p>
      <p>
        Fetched at <code>{rates.fetchedAt}</code>
        <br />
        Page rendered at <code>{renderedAt}</code>
      </p>
      <p>Reload: the page renders again, but the rate comes from the cache.</p>
      <form method="post" action="/api/revalidate">
        <button type="submit">Fetch a fresh rate</button>
      </form>
    </main>
  );
}
