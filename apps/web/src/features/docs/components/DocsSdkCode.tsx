"use client";

import { stegaClean } from "next-sanity";
import { docsSdk } from "../sdks";
import { CodeBlockRenderer } from "./DocPortableText";
import { useDocsSdk } from "./DocsSdkContext";
import { DocsSdkLogo } from "./DocsSdkLogo";

interface SdkCodeVariant {
  _key: string;
  sdks?: string[];
  filename?: string;
  language?: string;
  code?: string;
}

/** Code that follows the SDK picked in the sidebar; the first version is the fallback. */
export function DocsSdkCode({
  value,
}: {
  value: { variants?: SdkCodeVariant[] };
}) {
  const [sdkId] = useDocsSdk();
  // Draft previews carry invisible editing marks on the SDK ids.
  const variants = (value.variants ?? []).map((variant) => ({
    ...variant,
    sdks: variant.sdks?.map((id) => stegaClean(id)),
  }));
  const match = variants.find((variant) => variant.sdks?.includes(sdkId));
  const shown = match ?? variants[0];
  if (!shown) return null;
  // Name the reader's SDK when the code is for it, otherwise the one it's for.
  const sdk = docsSdk(match ? sdkId : shown.sdks?.[0]);

  return (
    <CodeBlockRenderer
      value={shown}
      label={
        sdk && (
          <span className="flex items-center gap-1.5 font-sans text-[11px] text-muted-foreground">
            <DocsSdkLogo sdk={sdk} size={12} />
            {sdk.name}
          </span>
        )
      }
    />
  );
}
