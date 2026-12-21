"use bun";

import { Clock } from "./clock";
import { Counter } from "./counter";

// This page is a server component: it renders to HTML and sends no JavaScript
// of its own. Only the two islands below run in the browser.
export default function Page() {
  const serverTime = new Date().toLocaleTimeString("en-GB");
  return (
    <main>
      <h1>Client components</h1>
      <p>
        Server time when this page rendered: <strong>{serverTime}</strong>
      </p>
      <p>
        Browser clock, an island: <Clock serverTime={serverTime} />
      </p>
      <p>
        <Counter start={0} />
      </p>
      <p>Props passed to an island must be plain data, such as strings, numbers and arrays.</p>
    </main>
  );
}
