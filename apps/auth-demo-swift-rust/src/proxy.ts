import { multivrsProxy } from "@multivrs/swift-rust";

// Keeps sign-ins fresh on every page and sends signed-out people on
// /dashboard to sign in.
export default multivrsProxy({ protect: ["/dashboard"] });
