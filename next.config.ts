import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Keep secrets out of any client bundle: nothing here is exposed to the browser.
  poweredByHeader: false,
};

export default nextConfig;
