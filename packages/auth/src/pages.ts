// Where people sign in, for the server and the browser alike.

/** The app's own page, unless it says otherwise. */
export const SIGN_IN_PAGE = "/sign-in";
/** In place of a path: the page Multivrs makes. */
export const HOSTED = "hosted";

/** A page with `<SignIn />` on it, opened to make an account. */
export const asSignUp = (page: string) => `${page}${page.includes("?") ? "&" : "?"}sign_up=1`;
