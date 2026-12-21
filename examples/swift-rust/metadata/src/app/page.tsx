import { Link } from "swift-rust/link";
import { products } from "@/lib/products";

export const metadata = {
  title: "Home",
  openGraph: { title: "Acme rockets", images: [{ url: "/og.jpg", width: 1200, height: 630 }] },
};

export default function Home() {
  return (
    <main>
      <h1>Acme</h1>
      <p>View the page source to see the tags each page adds to its head.</p>
      <ul>
        {products.map((product) => (
          <li key={product.slug}>
            <Link href={`/products/${product.slug}`}>{product.name}</Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
