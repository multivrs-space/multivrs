import { notFound } from "swift-rust/router";

const copy: Record<string, { title: string; body: string; other: string }> = {
  en: {
    title: "Hello",
    body: "The proxy sent you here from /, using your browser's language.",
    other: "Passer en français",
  },
  fr: {
    title: "Bonjour",
    body: "Le proxy vous a envoyé ici depuis /, selon la langue de votre navigateur.",
    other: "Switch to English",
  },
};

export function generateStaticParams() {
  return Object.keys(copy).map((lang) => ({ lang }));
}

export default function LanguageHome({ params }: { params: { lang: string } }) {
  const text = copy[params.lang];
  if (!text) notFound();
  const other = params.lang === "en" ? "fr" : "en";
  return (
    <main lang={params.lang}>
      <h1>{text.title}</h1>
      <p>{text.body}</p>
      <form method="post" action="/language">
        <button type="submit" name="lang" value={other}>
          {text.other}
        </button>
      </form>
    </main>
  );
}
