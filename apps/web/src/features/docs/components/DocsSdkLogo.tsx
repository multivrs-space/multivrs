import Image from "next/image";
import type { DocsSdk } from "../sdks";

/** An SDK's logo, switching to its dark-mode version where it has one. */
export function DocsSdkLogo({
  sdk,
  size = 16,
  className = "",
}: {
  sdk: DocsSdk;
  size?: number;
  className?: string;
}) {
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
