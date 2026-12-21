export default function Page() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="text-4xl font-semibold tracking-tight">Tailwind CSS</h1>
      <p className="mt-4 text-lg text-stone-600 dark:text-stone-400">
        Utility classes, compiled by PostCSS when the page is built.
      </p>
      <div className="mt-8 grid gap-4 sm:grid-cols-2">
        {[
          { title: "Compiled once", body: "Styles are built with the page, not in the browser." },
          { title: "Small", body: "Only the classes you use end up in the CSS." },
        ].map(({ title, body }) => (
          <div key={title} className="rounded-xl border border-stone-200 p-5 dark:border-stone-800">
            <h2 className="font-medium">{title}</h2>
            <p className="mt-1 text-sm text-stone-500">{body}</p>
          </div>
        ))}
      </div>
    </main>
  );
}
