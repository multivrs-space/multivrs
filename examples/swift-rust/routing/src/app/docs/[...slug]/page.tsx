export function generateStaticParams() {
  return [{ slug: ["guides", "setup"] }, { slug: ["reference", "config"] }];
}

export default function DocsPage({ params }: { params: { slug: string[] } }) {
  return (
    <main>
      <h1>Docs</h1>
      <p>
        One file matches every path under /docs. This one is <code>{params.slug.join(" / ")}</code>.
      </p>
    </main>
  );
}
