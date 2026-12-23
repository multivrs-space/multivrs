"use client";

import { useState } from "react";
import {
  DASH_FIELD,
  DASH_MENU,
  DASH_MENU_ITEM,
} from "@/components/dashboard/menu";
import { SegmentedControl } from "@/components/dashboard/SegmentedControl";
import { LiveSquareTerminal } from "@/components/icons/animated";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CodeBlock } from "@/features/dashboard/components/CodeBlock";
import {
  SettingsCard,
  SettingsCardBody,
} from "@/features/dashboard/components/settings/SettingsCard";
import { AuthField } from "./AuthField";
import { AuthLayoutPicker } from "./AuthLayoutPicker";
import { AddressField, addressOk } from "./AuthLookFields";
import {
  APPEARANCE_FRAMEWORKS,
  appearanceCode,
  appearanceOf,
  type PreviewLook,
} from "./appearance-code";

const THEMES: Record<PreviewLook["theme"], string> = {
  default: "Default",
  soft: "Soft: round and quiet",
  sharp: "Sharp: square corners, strong lines",
  paper: "Paper: warm, with serif headings",
  midnight: "Midnight: dark on every page",
  shadcn: "shadcn/ui: your app's own colours",
};

/** Try a look on the preview and copy the code for it. Nothing here is saved. */
export function AuthCodeLook({
  color,
  look,
  onChange,
}: {
  color: string;
  look: PreviewLook;
  onChange: (look: PreviewLook) => void;
}) {
  const [framework, setFramework] = useState("swift-rust");
  const set = (part: Partial<PreviewLook>) => onChange({ ...look, ...part });
  const { file, code } = appearanceCode(
    framework,
    appearanceOf({ ...look, image: addressOk(look.image) ? look.image : "" }),
  );
  return (
    <SettingsCard id="code">
      <SettingsCardBody
        description="How sign-in looks in your app is set in your code. Try it on the preview, then copy it. Nothing here is saved or changes your app."
        icon={LiveSquareTerminal}
        title="Style it in your app"
      >
        <div className="grid gap-5">
          <Pick
            id="look-theme"
            label="Theme"
            onChange={(theme) => set({ theme: theme as PreviewLook["theme"] })}
            options={THEMES}
            value={look.theme}
          />
          <AuthLayoutPicker
            color={color}
            onChange={(layout) => set({ layout })}
            onNone={() => set({ layout: "none" })}
            value={look.layout}
          />
          {look.layout === "split" ? (
            <>
              <AuthField
                id="look-headline"
                label="Headline"
                maxLength={80}
                onChange={(headline) => set({ headline })}
                optional
                placeholder="Say what your app is for"
                value={look.headline}
              />
              <AuthField
                id="look-tagline"
                label="Line under it"
                maxLength={200}
                onChange={(tagline) => set({ tagline })}
                optional
                value={look.tagline}
              />
            </>
          ) : null}
          {look.layout === "split" || look.layout === "cover" ? (
            <AddressField
              hint="Leave it empty for artwork drawn from your colour. In your code, a path such as /sign-in.jpg works too."
              id="look-image"
              label="Picture address"
              ok={addressOk(look.image)}
              onChange={(image) => set({ image })}
              placeholder="https://example.com/sign-in.jpg"
              value={look.image}
            />
          ) : null}
          <div className="grid gap-2">
            <span className="text-xs font-medium">
              Google, GitHub and other buttons
            </span>
            <SegmentedControl
              aria-label="Google, GitHub and other buttons"
              className="justify-self-start"
              onChange={(buttons) => set({ buttons })}
              options={[
                { label: "Rows", value: "rows" },
                { label: "Side by side", value: "columns" },
                { label: "Icons", value: "icons" },
              ]}
              value={look.buttons}
            />
          </div>
          <Pick
            id="look-framework"
            label="Your framework"
            onChange={setFramework}
            options={Object.fromEntries(
              APPEARANCE_FRAMEWORKS.map((name) => [name, name]),
            )}
            value={framework}
          />
          <CodeBlock code={code} file={file} />
          <p className="text-[12.5px] leading-relaxed text-muted-foreground">
            Colours, fonts, corners, spacing and your own CSS classes go in the
            same place.{" "}
            <a
              className="text-foreground underline underline-offset-4"
              href="/docs/auth/components/appearance"
              rel="noopener"
              target="_blank"
            >
              See everything you can change
            </a>
          </p>
        </div>
      </SettingsCardBody>
    </SettingsCard>
  );
}

function Pick({
  id,
  label,
  options,
  value,
  onChange,
}: {
  id: string;
  label: string;
  options: Record<string, string>;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="grid gap-2">
      <Label className="text-xs" htmlFor={id}>
        {label}
      </Label>
      <Select onValueChange={(next) => next && onChange(next)} value={value}>
        <SelectTrigger className={`${DASH_FIELD} w-full`} id={id}>
          <SelectValue>{options[value]}</SelectValue>
        </SelectTrigger>
        <SelectContent className={DASH_MENU}>
          {Object.entries(options).map(([key, text]) => (
            <SelectItem className={DASH_MENU_ITEM} key={key} value={key}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
