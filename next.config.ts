import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  // Minimal self-contained server for the Docker image (portability rule).
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // The message queue (#80) only sends jobs from the app; keep pg-boss and its pg driver unbundled.
  serverExternalPackages: ["pg-boss", "pdfkit"],
  // PDF fonts (ADR 0012) are read from disk at run time: keep them in the standalone output.
  outputFileTracingIncludes: { "/**": ["./assets/fonts/**"] },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

export default withNextIntl(nextConfig);
