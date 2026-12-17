import { multivrsAuth } from "@multivrs/auth/next";
import { localFetch } from "./local-fetch";

// Issuer, client id and secret key come from MULTIVRS_AUTH_* in .env.local.
export const { handlers, proxy, auth, currentUser, paths } = multivrsAuth({
  protect: ["/dashboard"],
  fetch: localFetch,
});

export const issuer = process.env.MULTIVRS_AUTH_ISSUER ?? "";
