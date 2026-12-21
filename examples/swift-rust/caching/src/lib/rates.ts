import { cache } from "swift-rust/cache";

// Stands in for a slow call to another service. cache() keeps the result
// until something revalidates its tag.
export const getRates = cache(
  async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { usdToEur: (0.9 + Math.random() / 20).toFixed(4), fetchedAt: new Date().toISOString() };
  },
  { tags: ["rates"] },
);
