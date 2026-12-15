import type { MetadataRoute } from "next";

import { client } from "@/lib/sanity/client";

export const revalidate = 3600; // 1 hour
import { querySitemapData } from "@/lib/sanity/query";
import { getBaseUrl } from "@/utils";

interface SitemapPage {
  slug: string;
  lastModified: string | null;
}

const baseUrl = getBaseUrl();
const supplementalIndexableSlugs = ["/advertise", "/blog/best-flirt-poles"];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const {
    slugPages,
    blogPages,
    breedPages,
    organisationPages,
    organisationIndex,
  } = await client.fetch(querySitemapData);
  const entries: MetadataRoute.Sitemap = [
    {
      url: baseUrl,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 1,
    },
    {
      url: `${baseUrl}/sitemap-index`,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.5,
    },
    {
      url: `${baseUrl}/blog`,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.9,
    },
    {
      url: `${baseUrl}/breeds`,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.9,
    },
    ...(!organisationIndex?.seoNoIndex
      ? [
          {
            url: `${baseUrl}/organisations`,
            lastModified: new Date(),
            changeFrequency: "weekly" as const,
            priority: 0.9,
          },
        ]
      : []),
    ...(slugPages as SitemapPage[]).map((page) => ({
      url: `${baseUrl}${page.slug}`,
      lastModified: new Date(page.lastModified ?? new Date()),
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
    ...(blogPages as SitemapPage[]).map((page) => ({
      url: `${baseUrl}${page.slug}`,
      lastModified: new Date(page.lastModified ?? new Date()),
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
    ...(breedPages as SitemapPage[]).map((page) => ({
      url: `${baseUrl}${page.slug}`,
      lastModified: new Date(page.lastModified ?? new Date()),
      changeFrequency: "monthly" as const,
      priority: 0.7,
    })),
    ...(organisationPages as SitemapPage[]).map((page) => ({
      url: `${baseUrl}${page.slug}`,
      lastModified: new Date(page.lastModified ?? new Date()),
      changeFrequency: "monthly" as const,
      priority: 0.7,
    })),
    ...supplementalIndexableSlugs.map((slug) => ({
      url: `${baseUrl}${slug}`,
      lastModified: new Date(),
      changeFrequency: "weekly" as const,
      priority: 0.8,
    })),
  ];

  return entries.filter(
    (entry, index, allEntries) =>
      allEntries.findIndex((candidate) => candidate.url === entry.url) ===
      index,
  );
}
