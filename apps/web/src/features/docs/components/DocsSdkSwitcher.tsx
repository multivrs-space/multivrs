"use client";

import { Check, ChevronsUpDown } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  DEFAULT_DOCS_SDK,
  DOCS_SDK_GROUPS,
  DOCS_SDKS,
  type DocsSdkGroup,
  docsSdk,
} from "../sdks";
import { useDocsSdk } from "./DocsSdkContext";
import { DocsSdkLogo } from "./DocsSdkLogo";

const GROUP_ORDER: DocsSdkGroup[] = ["popular", "official", "any"];

/** Picks the language or framework every page's code is shown in. */
export function DocsSdkSwitcher() {
  const [sdkId, setSdk] = useDocsSdk();
  const current = docsSdk(sdkId) ?? docsSdk(DEFAULT_DOCS_SDK);
  if (!current) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <span className="px-1 text-xs font-medium text-muted-foreground">
        Your SDK
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-muted px-3 py-2.5 text-left text-sm font-medium text-foreground outline-none transition-colors hover:border-ring focus-visible:border-ring">
          <DocsSdkLogo sdk={current} size={18} />
          <span className="flex-1 truncate">{current.name}</span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="max-h-[min(32rem,var(--radix-dropdown-menu-content-available-height))] w-(--radix-dropdown-menu-trigger-width) overflow-y-auto"
        >
          {GROUP_ORDER.map((group, index) => (
            <DropdownMenuGroup key={group}>
              {index > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                {DOCS_SDK_GROUPS[group]}
              </DropdownMenuLabel>
              {DOCS_SDKS.filter((sdk) => sdk.group === group).map((sdk) => (
                <DropdownMenuItem
                  key={sdk.id}
                  onSelect={() => setSdk(sdk.id)}
                  className="cursor-pointer gap-2.5"
                >
                  <DocsSdkLogo sdk={sdk} />
                  <span className="flex-1 truncate">{sdk.name}</span>
                  {sdk.id === current.id && (
                    <Check className="size-4 text-foreground" />
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
