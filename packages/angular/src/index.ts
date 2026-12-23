// Multivrs for Angular.
//
//   // main.ts
//   bootstrapApplication(App, {
//     providers: [provideMultivrs({ issuer: "https://acme.auth.multivrs.app", clientId: "app_…" })],
//   });
//
//   // A component
//   @Component({
//     imports: [SignedIn, SignedOut, SignInButton, UserButton],
//     template: `
//       <button *mvSignedOut mvSignInButton>Sign in</button>
//       <mv-user-button *mvSignedIn [showName]="true" />
//       Hi {{ auth.user()?.name }}
//     `,
//   })
//   export class Header {
//     auth = injectAuth();
//   }
//
// `<mv-sign-in />` is the sign-in form itself, on a page of yours, and
// `canActivate: [signedInGuard]` keeps a route for signed-in people. Leave out
// `issuer` and `clientId` when your server has the Multivrs sign-in routes.

export type {
  ActiveOrganization,
  Appearance,
  AppearanceColor,
  AppearancePage,
  AppearancePart,
  AppearanceTheme,
  FlowResult,
  InitialSession,
  Multivrs,
  MultivrsOptions,
  MyInvitation,
  MyOrganization,
  Needs,
  OrganizationSuggestion,
  Organizations,
  OtherAccount,
  Profile,
  ScreenAppearance,
  SessionState,
  SignInOptions,
  SignOutOptions,
  TokenOptions,
} from "@multivrs/js";
export {
  type Allowed,
  Protect,
  SignedIn,
  SignedOut,
  SignInButton,
  SignOutButton,
  SignUpButton,
} from "./directives";
export {
  type InjectAuth,
  injectAccounts,
  injectAuth,
  injectMultivrs,
  injectOrganizations,
  provideMultivrs,
  signedInGuard,
} from "./provide";
export * from "./screens";
