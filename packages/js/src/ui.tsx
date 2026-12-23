// The ready-made screens. Loaded when the first one is shown, so an app that
// draws its own never downloads them.

import {
  ActingBanner,
  CreateOrganization,
  GoogleOneTap,
  OrganizationProfile,
  OrganizationSwitcher,
  SignIn,
  SignUp,
  UserButton,
  UserProfile,
} from "@multivrs/react";
import { SourceProvider } from "@multivrs/react/source";
import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import type { Drawn, ScreenName, ScreenSetup } from "./screens";

const SCREENS: Record<ScreenName, ComponentType<any>> = {
  "acting-banner": ActingBanner,
  "create-organization": CreateOrganization,
  "google-one-tap": GoogleOneTap,
  "organization-profile": OrganizationProfile,
  "organization-switcher": OrganizationSwitcher,
  "sign-in": SignIn,
  "sign-up": SignUp,
  "user-button": UserButton,
  "user-profile": UserProfile,
};

export function draw(name: ScreenName, into: Element, setup: ScreenSetup): Drawn {
  const Screen = SCREENS[name];
  if (!Screen) throw new Error(`Multivrs: there's no screen called ${name}.`);
  const root = createRoot(into);
  return {
    show: (props) =>
      root.render(
        <SourceProvider {...setup}>
          <Screen {...props} />
        </SourceProvider>,
      ),
    remove: () => root.unmount(),
  };
}
