import { notFound } from "swift-rust/router";
import { getPost, posts } from "@/lib/posts";

// Builds one page per post ahead of time.
export function generateStaticParams() {
  return posts.map((post) => ({ slug: post.slug }));
}

export function generateMetadata({ params }: { params: { slug: string } }) {
  return { title: getPost(params.slug)?.title ?? "Not found" };
}

export default function PostPage({ params }: { params: { slug: string } }) {
  const post = getPost(params.slug);
  if (!post) notFound();
  return (
    <article>
      <h1>{post.title}</h1>
      <p>{post.body}</p>
    </article>
  );
}
