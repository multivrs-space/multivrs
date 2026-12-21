import type { NextConfig } from "next";

const config: NextConfig = {
  // The SDK ships TypeScript source from the workspace.
  transpilePackages: ["@multivrs/auth", "@multivrs/nextjs", "@multivrs/react"],
};

export default config;
