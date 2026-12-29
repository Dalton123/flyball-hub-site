import type { Metadata } from "next";

import type { Maybe } from "@/types";
import { capitalize, getBaseUrl } from "@/utils";

// Site-wide configuration interface
interface SiteConfig {
  title: string;
  description: string;
  twitterHandle: string;
  keywords: string[];
}

// Page-specific SEO data interface
interface PageSeoData extends Metadata {
  title?: string;
  description?: string;
  slug?: string;
  contentId?: string;
  contentType?: string;
  ogImageUrl?: string;
  keywords?: string[];
  seoNoIndex?: boolean;
  pageType?: Extract<Metadata["openGraph"], { type: string }>["type"];
  // Article-specific properties
  publishedTime?: string;
  modifiedTime?: string;
  author?: string;
}

// OpenGraph image generation parameters
interface OgImageParams {
  type?: string;
  id?: string;
}

// Default site configuration
const siteConfig: SiteConfig = {
  title: "Flyball Hub",
  description:
    "Manage flyball teams, dogs, training sessions and RSVPs in one simple app, wherever your club races.",
  twitterHandle: "@flyballhub", // Update this to your actual Twitter handle
  keywords: [
    "flyball",
    "dogs",
    "training",
    "teams",
    "rsvp",
    "canine",
    "sport",
    "agility",
    "competition",
  ],
};

// Branded 1200x630 card for pages without a picture of their own.
const DEFAULT_SHARE_IMAGE =
  "https://cdn.sanity.io/images/5dgblz32/production/7b50622f54181326d62cef0bb2b2759078b1b96c-1536x1024.webp?w=1200&h=630&fit=fill&bg=fbf2d6&fm=jpg&q=85";

function generateOgImageUrl(params: OgImageParams = {}): string {
  if (process.env.NEXT_PUBLIC_STATIC_SITE === "true") {
    return DEFAULT_SHARE_IMAGE;
  }

  const { type, id } = params;
  const searchParams = new URLSearchParams();

  if (id) searchParams.set("id", id);
  if (type) searchParams.set("type", type);

  const baseUrl = getBaseUrl();
  return `${baseUrl}/api/og?${searchParams.toString()}`;
}

function buildPageUrl({
  baseUrl,
  slug,
}: {
  baseUrl: string;
  slug: string;
}): string {
  const normalizedSlug = slug.startsWith("/") ? slug : `/${slug}`;
  return `${baseUrl}${normalizedSlug}`;
}

function extractTitle({
  pageTitle,
  slug,
  siteTitle,
}: {
  pageTitle?: Maybe<string>;
  slug: string;
  siteTitle: string;
}): string {
  if (pageTitle) return pageTitle;
  if (slug && slug !== "/") return capitalize(slug.replace(/^\//, ""));
  return siteTitle;
}

export function getSEOMetadata(page: PageSeoData = {}): Metadata {
  const {
    title: pageTitle,
    description: pageDescription,
    slug = "/",
    contentId,
    contentType,
    ogImageUrl,
    keywords: pageKeywords = [],
    seoNoIndex = false,
    pageType = "website",
    publishedTime,
    modifiedTime,
    author,
    ...pageOverrides
  } = page;

  const baseUrl = getBaseUrl();
  const pageUrl = buildPageUrl({ baseUrl, slug });

  const defaultTitle = extractTitle({
    pageTitle,
    slug,
    siteTitle: siteConfig.title,
  });
  const defaultDescription = pageDescription || siteConfig.description;
  const allKeywords = [...siteConfig.keywords, ...pageKeywords];

  const ogImage =
    ogImageUrl ??
    generateOgImageUrl({
      type: contentType,
      id: contentId,
    });

  const fullTitle =
    defaultTitle === siteConfig.title ||
    defaultTitle.includes(`| ${siteConfig.title}`)
      ? defaultTitle
      : `${defaultTitle} | ${siteConfig.title}`;

  // Build default metadata object
  const defaultMetadata: Metadata = {
    title: fullTitle,
    description: defaultDescription,
    creator: siteConfig.title,
    authors: [{ name: siteConfig.title }],
    keywords: allKeywords,
    robots: seoNoIndex ? "noindex, nofollow" : "index, follow",
    twitter: {
      card: "summary_large_image",
      images: [ogImage],
      creator: siteConfig.twitterHandle,
      site: siteConfig.twitterHandle,
      title: defaultTitle,
      description: defaultDescription,
    },
    alternates: {
      canonical: pageUrl,
    },
    openGraph: {
      type: pageType ?? "website",
      siteName: siteConfig.title,
      description: defaultDescription,
      title: defaultTitle,
      images: [
        {
          url: ogImage,
          width: 1200,
          height: 630,
          alt: defaultTitle,
          secureUrl: ogImage,
        },
      ],
      url: pageUrl,
      // Article-specific properties (only included when pageType is 'article')
      ...(pageType === "article" && {
        publishedTime,
        modifiedTime,
        authors: author ? [author] : undefined,
      }),
    },
  };

  // Override any defaults with page-specific metadata
  return {
    ...defaultMetadata,
    ...pageOverrides,
  };
}
