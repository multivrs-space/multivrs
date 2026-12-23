"use client";

import { MultivrsProvider, SignIn } from "@multivrs/nextjs";

export default function SignInPage() {
  return (
    <MultivrsProvider>
      <SignIn />
    </MultivrsProvider>
  );
}
