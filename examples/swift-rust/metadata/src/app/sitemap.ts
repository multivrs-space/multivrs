import { products } from "@/lib/products";

export default function sitemap() {
  return [
    { url: "https://example.com", changeFrequency: "weekly", priority: 1 },
    ...products.map((product) => ({
      url: `https://example.com/products/${product.slug}`,
      changeFrequency: "monthly",
      priority: 0.8,
    })),
  ];
}
