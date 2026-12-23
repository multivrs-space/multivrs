import type { ScreenName, Screens, SessionState } from "@multivrs/js";
import {
  type DefineSetupFnComponent,
  defineComponent,
  h,
  onBeforeUnmount,
  onMounted,
  type PropType,
  type SlotsType,
  shallowRef,
  watch,
} from "vue";
import { useMultivrs, useSession } from "./plugin";

/** Shown only to signed-in people, once that's known. */
export const SignedIn = defineComponent({
  name: "SignedIn",
  setup(_, { slots }) {
    const session = useSession();
    return () => (session.value.isLoaded && session.value.isSignedIn ? slots.default?.() : null);
  },
});

/** Shown only to signed-out people, once that's known. */
export const SignedOut = defineComponent({
  name: "SignedOut",
  setup(_, { slots }) {
    const session = useSession();
    return () => (session.value.isLoaded && !session.value.isSignedIn ? slots.default?.() : null);
  },
});

/**
 * Shown only to signed-in people who pass, with the `fallback` slot for the
 * rest. It hides things; your server still has to check who is asking.
 */
export const Protect = defineComponent({
  name: "Protect",
  props: {
    /** Anything else to ask of the session. */
    condition: Function as PropType<(session: SessionState) => boolean>,
    /** Whether guests, who have no account yet, count. */
    guests: { default: true, type: Boolean },
    /** What their role in the organization has to allow, such as `invoices:write`. */
    permission: String,
    /** Their role in the organization they're working in, such as `admin`. */
    role: String,
    /** The short name of a team they're in there, such as `design`. */
    team: String,
  },
  slots: Object as SlotsType<{ default?: () => unknown; fallback?: () => unknown }>,
  setup(props, { slots }) {
    const multivrs = useMultivrs();
    const session = useSession();
    return () => {
      const now = session.value;
      if (!now.isLoaded) return null;
      const { condition, guests, permission, role, team } = props;
      const allowed =
        now.isSignedIn &&
        (guests || !now.isGuest) &&
        ((!role && !permission && !team) || multivrs.has({ permission, role, team })) &&
        (condition?.(now) ?? true);
      return allowed ? slots.default?.() : slots.fallback?.();
    };
  },
});

function button(name: string, words: string, press: "signIn" | "signUp" | "signOut") {
  return defineComponent({
    name,
    props: {
      /** After signing out: where to go. */
      redirectTo: String,
      /** Where to land after signing in. Default: the page they're on. */
      returnTo: String,
    },
    setup(props, { slots }) {
      const multivrs = useMultivrs();
      const pressed = (event: MouseEvent) => {
        if (event.defaultPrevented) return;
        void (press === "signOut"
          ? multivrs.signOut({ redirectTo: props.redirectTo })
          : multivrs[press]({ returnTo: props.returnTo }));
      };
      return () => h("button", { onClick: pressed, type: "button" }, slots.default?.() ?? words);
    },
  });
}

/** A plain button that opens your sign-in page. Style it like any button. */
export const SignInButton = button("SignInButton", "Sign in", "signIn");
/** A plain button that opens your sign-up page. */
export const SignUpButton = button("SignUpButton", "Create an account", "signUp");
/** A plain button that signs out. */
export const SignOutButton = button("SignOutButton", "Sign out", "signOut");

type Options<Name extends ScreenName> = Omit<Screens[Name], "className" | "style">;

/** One of the ready-made screens. Its class and style go on the element around it. */
function screen<Name extends ScreenName>(
  name: Name,
  title: string,
  options: (keyof Options<Name> & string)[],
): DefineSetupFnComponent<Options<Name>> {
  // The class and style someone gives fall through to this component's element.
  return defineComponent(
    (props: Options<Name>) => {
      const multivrs = useMultivrs();
      const at = shallowRef<HTMLElement | null>(null);
      onMounted(() => {
        if (!at.value) return;
        const given = () =>
          Object.fromEntries(
            Object.entries(props).filter(([, value]) => value !== undefined),
          ) as Screens[Name];
        const shown = multivrs.show(name, at.value, given());
        watch(given, (next) => shown.update(next), { deep: true });
        onBeforeUnmount(() => shown.remove());
      });
      return () => h("div", { ref: at });
    },
    { name: title, props: options as never },
  ) as DefineSetupFnComponent<Options<Name>>;
}

/** The sign-in form itself, on a page of yours. */
export const SignIn = screen("sign-in", "SignIn", [
  "appearance",
  "redirectTo",
  "signUpUrl",
  "title",
]);
/** The sign-up form, on a page of yours. */
export const SignUp = screen("sign-up", "SignUp", [
  "appearance",
  "redirectTo",
  "signInUrl",
  "title",
]);
/** Their picture, with a menu: manage account, sign out. */
export const UserButton = screen("user-button", "UserButton", [
  "appearance",
  "links",
  "multipleAccounts",
  "redirectTo",
  "showName",
  "userProfileUrl",
]);
/** Their account: profile, password, passkeys, sessions. */
export const UserProfile = screen("user-profile", "UserProfile", ["appearance", "redirectTo"]);
/** The organization they're working in, and their others. */
export const OrganizationSwitcher = screen("organization-switcher", "OrganizationSwitcher", [
  "appearance",
  "createOrganizationUrl",
  "hidePersonal",
  "organizationProfileUrl",
]);
/** That organization: its people, roles and invitations. */
export const OrganizationProfile = screen("organization-profile", "OrganizationProfile", [
  "appearance",
]);
/** A form to make an organization. */
export const CreateOrganization = screen("create-organization", "CreateOrganization", [
  "appearance",
  "onCreated",
  "redirectTo",
]);
/** Says so while one of your people is signed in as somebody else. */
export const ActingBanner = screen("acting-banner", "ActingBanner", ["appearance", "redirectTo"]);
/** Google's own prompt, for people signed in to Google. */
export const GoogleOneTap = screen("google-one-tap", "GoogleOneTap", ["redirectTo"]);
