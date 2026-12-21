import { multivrsProxy } from "@multivrs/swift-rust";

// Keeps sign-ins fresh, and sends signed-out people on /dashboard to sign in.
export default multivrsProxy({ protect: ["/dashboard"] });
