import { notFound } from "swift-rust/router";
import { products } from "@/lib/products";

const find = (slug: string) => products.find((product) => product.slug === slug);

export function generateStaticParams() {
  return products.map((product) => ({ slug: product.slug }));
}

// Metadata that depends on the page's data.
export function generateMetadata({ params }: { params: { slug: string } }) {
  const product = find(params.slug);
  if (!product) return { title: "Not found" };
  return {
    title: product.name,
    description: product.summary,
    alternates: { canonical: `/products/${product.slug}` },
    openGraph: { title: product.name, description: product.summary },
  };
}

export default function ProductPage({ params }: { params: { slug: string } }) {
  const product = find(params.slug);
  if (!product) notFound();
  return (
    <main>
      <h1>{product.name}</h1>
      <p>{product.summary}</p>
    </main>
  );
}
