import {
  afterNextRender,
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  effect,
  inject,
  input,
} from "@angular/core";
import type { ScreenName, Screens, Shown } from "@multivrs/js";
import { injectMultivrs } from "./provide";

/** One of the ready-made screens, inside this component's own element. */
@Directive()
abstract class Screen<Name extends ScreenName> {
  protected abstract given(): Screens[Name];

  protected constructor(name: Name) {
    const multivrs = injectMultivrs();
    const element: Element = inject(ElementRef).nativeElement;
    let shown: Shown<Name> | null = null;
    const options = () =>
      Object.fromEntries(
        Object.entries(this.given()).filter(([, value]) => value !== undefined),
      ) as Screens[Name];
    // Only in a browser: a server leaves the element empty.
    afterNextRender(() => {
      shown = multivrs.show(name, element, options());
    });
    effect(() => {
      const next = options();
      shown?.update(next);
    });
    inject(DestroyRef).onDestroy(() => shown?.remove());
  }
}

/** The sign-in form itself, on a page of yours. */
@Component({ host: { style: "display: block" }, selector: "mv-sign-in", template: "" })
export class SignIn extends Screen<"sign-in"> {
  readonly appearance = input<Screens["sign-in"]["appearance"]>();
  readonly redirectTo = input<Screens["sign-in"]["redirectTo"]>();
  readonly signUpUrl = input<Screens["sign-in"]["signUpUrl"]>();
  readonly title = input<Screens["sign-in"]["title"]>();

  constructor() {
    super("sign-in");
  }

  protected given(): Screens["sign-in"] {
    return {
      appearance: this.appearance(),
      redirectTo: this.redirectTo(),
      signUpUrl: this.signUpUrl(),
      title: this.title(),
    };
  }
}

/** The sign-up form, on a page of yours. */
@Component({ host: { style: "display: block" }, selector: "mv-sign-up", template: "" })
export class SignUp extends Screen<"sign-up"> {
  readonly appearance = input<Screens["sign-up"]["appearance"]>();
  readonly redirectTo = input<Screens["sign-up"]["redirectTo"]>();
  readonly signInUrl = input<Screens["sign-up"]["signInUrl"]>();
  readonly title = input<Screens["sign-up"]["title"]>();

  constructor() {
    super("sign-up");
  }

  protected given(): Screens["sign-up"] {
    return {
      appearance: this.appearance(),
      redirectTo: this.redirectTo(),
      signInUrl: this.signInUrl(),
      title: this.title(),
    };
  }
}

/** Their picture, with a menu: manage account, sign out. */
@Component({ host: { style: "display: block" }, selector: "mv-user-button", template: "" })
export class UserButton extends Screen<"user-button"> {
  readonly appearance = input<Screens["user-button"]["appearance"]>();
  readonly links = input<Screens["user-button"]["links"]>();
  readonly multipleAccounts = input<Screens["user-button"]["multipleAccounts"]>();
  readonly redirectTo = input<Screens["user-button"]["redirectTo"]>();
  readonly showName = input<Screens["user-button"]["showName"]>();
  readonly userProfileUrl = input<Screens["user-button"]["userProfileUrl"]>();

  constructor() {
    super("user-button");
  }

  protected given(): Screens["user-button"] {
    return {
      appearance: this.appearance(),
      links: this.links(),
      multipleAccounts: this.multipleAccounts(),
      redirectTo: this.redirectTo(),
      showName: this.showName(),
      userProfileUrl: this.userProfileUrl(),
    };
  }
}

/** Their account: profile, password, passkeys, sessions. */
@Component({ host: { style: "display: block" }, selector: "mv-user-profile", template: "" })
export class UserProfile extends Screen<"user-profile"> {
  readonly appearance = input<Screens["user-profile"]["appearance"]>();
  readonly redirectTo = input<Screens["user-profile"]["redirectTo"]>();

  constructor() {
    super("user-profile");
  }

  protected given(): Screens["user-profile"] {
    return { appearance: this.appearance(), redirectTo: this.redirectTo() };
  }
}

/** The organization they're working in, and their others. */
@Component({
  host: { style: "display: block" },
  selector: "mv-organization-switcher",
  template: "",
})
export class OrganizationSwitcher extends Screen<"organization-switcher"> {
  readonly appearance = input<Screens["organization-switcher"]["appearance"]>();
  readonly createOrganizationUrl =
    input<Screens["organization-switcher"]["createOrganizationUrl"]>();
  readonly hidePersonal = input<Screens["organization-switcher"]["hidePersonal"]>();
  readonly organizationProfileUrl =
    input<Screens["organization-switcher"]["organizationProfileUrl"]>();

  constructor() {
    super("organization-switcher");
  }

  protected given(): Screens["organization-switcher"] {
    return {
      appearance: this.appearance(),
      createOrganizationUrl: this.createOrganizationUrl(),
      hidePersonal: this.hidePersonal(),
      organizationProfileUrl: this.organizationProfileUrl(),
    };
  }
}

/** That organization: its people, roles and invitations. */
@Component({ host: { style: "display: block" }, selector: "mv-organization-profile", template: "" })
export class OrganizationProfile extends Screen<"organization-profile"> {
  readonly appearance = input<Screens["organization-profile"]["appearance"]>();
  constructor() {
    super("organization-profile");
  }

  protected given(): Screens["organization-profile"] {
    return { appearance: this.appearance() };
  }
}

/** A form to make an organization. */
@Component({ host: { style: "display: block" }, selector: "mv-create-organization", template: "" })
export class CreateOrganization extends Screen<"create-organization"> {
  readonly appearance = input<Screens["create-organization"]["appearance"]>();
  readonly onCreated = input<Screens["create-organization"]["onCreated"]>();
  readonly redirectTo = input<Screens["create-organization"]["redirectTo"]>();

  constructor() {
    super("create-organization");
  }

  protected given(): Screens["create-organization"] {
    return {
      appearance: this.appearance(),
      onCreated: this.onCreated(),
      redirectTo: this.redirectTo(),
    };
  }
}

/** Says so while one of your people is signed in as somebody else. */
@Component({ host: { style: "display: block" }, selector: "mv-acting-banner", template: "" })
export class ActingBanner extends Screen<"acting-banner"> {
  readonly appearance = input<Screens["acting-banner"]["appearance"]>();
  readonly redirectTo = input<Screens["acting-banner"]["redirectTo"]>();

  constructor() {
    super("acting-banner");
  }

  protected given(): Screens["acting-banner"] {
    return { appearance: this.appearance(), redirectTo: this.redirectTo() };
  }
}

/** Google's own prompt, for people signed in to Google. */
@Component({ host: { style: "display: block" }, selector: "mv-google-one-tap", template: "" })
export class GoogleOneTap extends Screen<"google-one-tap"> {
  readonly redirectTo = input<Screens["google-one-tap"]["redirectTo"]>();

  constructor() {
    super("google-one-tap");
  }

  protected given(): Screens["google-one-tap"] {
    return { redirectTo: this.redirectTo() };
  }
}
