"use client";

import { MultivrsProvider, SignIn } from "@multivrs/nextjs/react";

export default function SignInPage() {
  return (
    <MultivrsProvider>
      <SignIn />
    </MultivrsProvider>
  );
}
