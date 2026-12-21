export interface Post {
  slug: string;
  title: string;
  body: string;
}

export const posts: Post[] = [
  {
    slug: "first-post",
    title: "First post",
    body: "Every folder in src/app with a page.tsx is a route.",
  },
  { slug: "second-post", title: "Second post", body: "Square brackets make a segment dynamic." },
];

export function getPost(slug: string): Post | undefined {
  return posts.find((post) => post.slug === slug);
}
