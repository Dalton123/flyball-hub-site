import { stegaClean } from "next-sanity";
import { notFound } from "next/navigation";

import { PageBuilder } from "@/components/pagebuilder";
import { ChristmasPremiumOffer } from "@/components/sections/christmas-premium-offer";
import { getMarketingPageTitle } from "@/lib/marketing-page-title";
import { client, getShareImageUrl } from "@/lib/sanity/client";
import { sanityFetch } from "@/lib/sanity/live";
import { querySlugPageData, querySlugPagePaths } from "@/lib/sanity/query";
import { getSEOMetadata } from "@/lib/seo";
import type { PagebuilderType } from "@/types";

const augustPricingSentence =
  /Eligible new teams that join by 31 August can get monthly Premium for £2\.99 a month for their first three months, then £5\.99 a month\. ?/;

function removeAugustHeroCopy(
  block: PagebuilderType<"hero">,
): PagebuilderType<"hero"> {
  return {
    ...block,
    badge:
      stegaClean(block.badge) === "August Premium offer"
        ? undefined
        : block.badge,
    richText:
      block.richText?.map((paragraph) => {
        if (
          paragraph._type !== "block" ||
          paragraph._key !== "pricing-hero-copy-20260805"
        ) {
          return paragraph;
        }

        return {
          ...paragraph,
          children: paragraph.children?.map((span) => ({
            ...span,
            text: span.text?.replace(augustPricingSentence, ""),
          })),
        };
      }) ?? null,
  };
}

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
          ogImageUrl: getShareImageUrl(pageData?.seoImage, pageData?.image),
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
  const isPricing = slugString === "pricing";
  const pageBlocks = Array.isArray(pageBuilder) ? pageBuilder : [];
  const blocks = isPricing
    ? pageBlocks
        .filter(
          (block) =>
            !(
              block._type === "cta" &&
              block._key === "71c20c3fbfd3" &&
              stegaClean(block.title) === "Save 50% on Premium this August"
            ),
        )
        .map((block) =>
          block._type === "hero" && block._key === "42825481287a"
            ? removeAugustHeroCopy(block)
            : block,
        )
    : pageBlocks;
  const heroBlock = blocks.find((block) => block._type === "hero");
  const offerAfter = isPricing ? (heroBlock ?? blocks[0]) : undefined;

  return !blocks.length ? (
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
    <PageBuilder
      pageBuilder={blocks}
      id={_id}
      type={_type}
      heading={(!heroBlock && title) || undefined}
      afterBlock={
        offerAfter && {
          key: offerAfter._key,
          content: <ChristmasPremiumOffer />,
        }
      }
    />
  );
}
