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

/**
 * Code that follows the SDK picked in the sidebar. A page with nothing for it
 * shows nothing: another framework's code is worse than none. What's for every
 * SDK is a plain code block.
 */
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
  const shown = variants.find((variant) => variant.sdks?.includes(sdkId));
  if (!shown) return null;
  const sdk = docsSdk(sdkId);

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
