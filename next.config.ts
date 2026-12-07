import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server in .next/standalone, deployed to Plesk by
  // .github/workflows/deploy.yml (static files are copied in separately)
  output: "standalone",
  // pdfkit reads its own data files from node_modules at runtime
  serverExternalPackages: ["pdfkit"],
  // the member PDFs' font, read from disk (member-pdf.ts)
  outputFileTracingIncludes: {
    "/api/**": ["./assets/fonts/*.ttf"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
