import type { NextRequest } from "next/server";
import { proxy as authProxy } from "@/lib/auth";

// Keeps the 60-second token fresh and sends signed-out people to sign in.
export default function proxy(request: NextRequest) {
  return authProxy(request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|woff2)$).*)"],
};
