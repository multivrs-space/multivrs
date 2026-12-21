"use client";

import { useState } from "react";

// "use client" makes this an island: it renders on the server like the rest of
// the page, then its JavaScript loads in the browser so it can respond to clicks.
export function Counter({ start }: { start: number }) {
  const [count, setCount] = useState(start);
  return (
    <button type="button" onClick={() => setCount((n) => n + 1)}>
      Clicked {count} times
    </button>
  );
}
