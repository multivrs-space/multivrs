import { InvoiceViewer } from "./invoice-viewer";

export default function Page() {
  return (
    <main>
      <h1>PDF</h1>
      <p>
        <code>{"<Pdf>"}</code> shows a PDF in the page, with page controls, instead of sending
        people to a download. <a href="/invoice.pdf">Download it instead</a>.
      </p>
      <InvoiceViewer />
    </main>
  );
}
