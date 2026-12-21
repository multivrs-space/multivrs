import type { ReactNode } from "react";
import { Link } from "swift-rust/link";
import { posts } from "@/lib/posts";

// Wraps every page under /blog. The root layout still wraps this one.
export default function BlogLayout({ children }: { children: ReactNode }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "12rem 1fr", gap: "2rem" }}>
      <aside>
        <strong>Posts</strong>
        <ul>
          {posts.map((post) => (
            <li key={post.slug}>
              <Link href={`/blog/${post.slug}`}>{post.title}</Link>
            </li>
          ))}
        </ul>
      </aside>
      <div>{children}</div>
    </div>
  );
}
