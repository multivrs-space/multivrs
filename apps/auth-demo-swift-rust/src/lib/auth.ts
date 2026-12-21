import { multivrsAuth } from "@multivrs/swift-rust";

// Everything under /dashboard needs a signed-in user.
export const { handlers, proxy, auth, currentUser, paths } = multivrsAuth({
  protect: ["/dashboard"],
});
