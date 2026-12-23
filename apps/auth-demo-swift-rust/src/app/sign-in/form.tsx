"use client";

import { MultivrsProvider, SignIn, SignUp } from "@multivrs/swift-rust";

export function SignInForm() {
  return (
    <MultivrsProvider>
      <SignIn signUpUrl="/sign-up" />
    </MultivrsProvider>
  );
}

export function SignUpForm() {
  return (
    <MultivrsProvider>
      <SignUp signInUrl="/sign-in" />
    </MultivrsProvider>
  );
}
