"use client";

import { useEffect, useState } from "react";

export function Clock({ serverTime }: { serverTime: string }) {
  const [now, setNow] = useState(serverTime);
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().toLocaleTimeString("en-GB")), 1000);
    return () => clearInterval(timer);
  }, []);
  return <time>{now}</time>;
}
