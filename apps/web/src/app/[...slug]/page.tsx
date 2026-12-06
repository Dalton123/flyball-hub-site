import { notFound } from "next/navigation";

import { PageBuilder } from "@/components/pagebuilder";
import { getMarketingPageTitle } from "@/lib/marketing-page-title";
import { client } from "@/lib/sanity/client";
import { sanityFetch } from "@/lib/sanity/live";
import { querySlugPageData, querySlugPagePaths } from "@/lib/sanity/query";
import { getSEOMetadata } from "@/lib/seo";

async function fetchSlugPageData(slug: string, stega = true) {
  return await sanityFetch({
    query: querySlugPageData,
    params: { slug: `/${slug}` },
    stega,
  });
}

async function fetchSlugPagePaths() {
  const slugs = await client.fetch(querySlugPagePaths);
  const paths: { slug: string[] }[] = [];
  for (const slug of slugs) {
    if (!slug) continue;
    const parts = slug.split("/").filter(Boolean);
    paths.push({ slug: parts });
  }
  return paths;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}) {
  const { slug } = await params;
  const slugString = slug.join("/");
  const { data: pageData } = await fetchSlugPageData(slugString, false);
  return getSEOMetadata(
    pageData
      ? {
          title: getMarketingPageTitle(
            slugString,
            pageData?.seoTitle,
            pageData?.title,
          ),
          description: pageData?.seoDescription ?? pageData?.description ?? "",
          slug: pageData?.slug,
          contentId: pageData?._id,
          contentType: pageData?._type,
        }
      : {},
  );
}

export async function generateStaticParams() {
  return await fetchSlugPagePaths();
}

export const revalidate = 300; // Revalidate slug pages every 5 minutes

export default async function SlugPage({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}) {
  const { slug } = await params;
  const slugString = slug.join("/");
  const { data: pageData } = await fetchSlugPageData(slugString);

  if (!pageData) {
    return notFound();
  }

  const { title, pageBuilder, _id, _type } = pageData ?? {};
  const hasHeroBlock =
    Array.isArray(pageBuilder) &&
    pageBuilder.some((block: { _type: string }) => block._type === "hero");

  return !Array.isArray(pageBuilder) || pageBuilder?.length === 0 ? (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex flex-col items-center justify-center min-h-[50vh] text-center p-4"
    >
      <h1 className="text-2xl font-semibold mb-4 capitalize">{title}</h1>
      <p className="text-muted-foreground mb-6">
        This page has no content blocks yet.
      </p>
    </main>
  ) : (
    <>
      {!hasHeroBlock && title && <h1 className="sr-only">{title}</h1>}
      <PageBuilder pageBuilder={pageBuilder} id={_id} type={_type} />
    </>
  );
}
