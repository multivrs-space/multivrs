import { Image } from "swift-rust/image";
import { LANDSCAPE_BLUR } from "@/lib/blur";

export default function Page() {
  return (
    <main>
      <h1>Image</h1>
      <p>
        Responsive markup from one source file, early loading for the image at the top of the page,
        and a blurred preview while it loads.
      </p>
      <Image
        src="/landscape.jpg"
        alt="Soft orange and blue lights on a purple gradient"
        width={1600}
        height={1000}
        sizes="(max-width: 44rem) 100vw, 44rem"
        placeholder="blur"
        blurDataURL={LANDSCAPE_BLUR}
        priority
        style={{ width: "100%", height: "auto", borderRadius: "0.75rem" }}
      />
    </main>
  );
}
