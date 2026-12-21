"use client";

import { Pdf } from "swift-rust/pdf";

// The viewer draws pages with PDF.js in the browser, so it runs as an island.
export function InvoiceViewer() {
  return (
    <Pdf
      className="pdf-viewer"
      src={{ url: "/invoice.pdf" }}
      height={720}
      showControls
      showPageNumbers
    />
  );
}
