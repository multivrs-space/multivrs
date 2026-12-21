export default function Home() {
  return (
    <main>
      <h1>Routing</h1>
      <p>Each link above is a different kind of route:</p>
      <ul>
        <li>
          <strong>Blog</strong>: a nested layout, and dynamic routes at <code>blog/[slug]</code>
        </li>
        <li>
          <strong>Docs</strong>: a catch-all route at <code>docs/[...slug]</code>
        </li>
        <li>
          <strong>Pricing</strong>: a route group, <code>(marketing)/pricing</code>, which keeps the
          group name out of the URL
        </li>
        <li>
          <strong>Missing page</strong>: <code>not-found.tsx</code>
        </li>
      </ul>
    </main>
  );
}
