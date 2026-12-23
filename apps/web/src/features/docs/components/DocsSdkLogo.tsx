import Image from "next/image";
import type { DocsSdk } from "../sdks";

/** An SDK's logo, its own for dark mode where it has one, or its initial. */
export function DocsSdkLogo({
  sdk,
  size = 16,
  className = "",
}: {
  sdk: DocsSdk;
  size?: number;
  className?: string;
}) {
  if (!sdk.icon) {
    return (
      <span
        aria-hidden
        className={`grid shrink-0 place-items-center rounded-[3px] bg-foreground font-semibold text-background leading-none ${className}`}
        style={{ fontSize: size * 0.6, height: size, width: size }}
      >
        {sdk.name[0]}
      </span>
    );
  }
  const common = { alt: "", width: size, height: size, unoptimized: true };
  if (!sdk.iconDark) {
    return (
      <Image
        {...common}
        src={sdk.icon}
        className={`shrink-0 object-contain ${className}`}
      />
    );
  }
  return (
    <>
      <Image
        {...common}
        src={sdk.icon}
        className={`shrink-0 object-contain dark:hidden ${className}`}
      />
      <Image
        {...common}
        src={sdk.iconDark}
        className={`hidden shrink-0 object-contain dark:block ${className}`}
      />
    </>
  );
}
