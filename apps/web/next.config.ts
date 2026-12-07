import bundleAnalyzer from "@next/bundle-analyzer";
import { client } from "@/lib/sanity/client";
import { queryRedirects } from "@/lib/sanity/query";
import type { NextConfig } from "next";

interface SanityRedirect {
  source: string;
  destination: string;
  permanent: boolean | null;
}

const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
});

const studioOrigin = process.env.NEXT_PUBLIC_SANITY_STUDIO_URL
  ? new URL(process.env.NEXT_PUBLIC_SANITY_STUDIO_URL).origin
  : undefined;

const nextConfig: NextConfig = {
  transpilePackages: ["@workspace/ui"],
  experimental: {
    reactCompiler: true,
    inlineCss: true,
  },
  // Icon library tree-shaking - prevents importing entire icon libraries
  // Note: lucide-react removed as it handles tree-shaking natively
  modularizeImports: {
    "@tabler/icons-react": {
      transform: "@tabler/icons-react/dist/esm/icons/{{member}}",
    },
  },
  logging: {
    fetches: {},
  },
  images: {
    // Sanity images use its CDN for resizing. Local images are pre-optimized assets.
    unoptimized: true,
    minimumCacheTTL: 31536000,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "cdn.sanity.io",
        pathname: `/images/${process.env.NEXT_PUBLIC_SANITY_PROJECT_ID}/**`,
      },
    ],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        has: [{ type: "host", value: ".*\\.workers\\.dev" }],
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      },
      {
        source: "/:path*",
        headers: [
          {
            key: "Strict-Transport-Security",
            value: "max-age=31536000; includeSubDomains; preload",
          },
          {
            key: "Content-Security-Policy",
            value: studioOrigin
              ? `frame-ancestors 'self' ${studioOrigin}`
              : "frame-ancestors 'none'",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
    ];
  },
  async redirects() {
    const sanityRedirects = await client.fetch<SanityRedirect[]>(queryRedirects);
    const redirects = sanityRedirects.map((redirect) => ({
      source: redirect.source,
      destination: redirect.destination,
      permanent: redirect.permanent ?? false,
    }));
    const legacyTrainingPath = "/blog/flyball-training";
    if (!redirects.some(({ source }) => source === legacyTrainingPath)) {
      redirects.push({
        source: legacyTrainingPath,
        destination: "/dogs-and-training-basics",
        permanent: true,
      });
    }
    return redirects;
  },
};

export default withBundleAnalyzer(nextConfig);
