import Link from "next/link";
import { notFound } from "next/navigation";

import { Breadcrumbs } from "@/components/breadcrumbs";
import { RichText } from "@/components/elements/rich-text";
import { SanityImage } from "@/components/elements/sanity-image";
import { TableOfContent } from "@/components/elements/table-of-content";
import {
  ArticleJsonLd,
  BreadcrumbJsonLd,
  HowToJsonLd,
  ItemListJsonLd,
} from "@/components/json-ld";
import { RelatedPosts } from "@/components/related-posts";
import { needsAffiliateDisclosure } from "@/lib/affiliate-tracking";
import { client, getShareImageUrl } from "@/lib/sanity/client";
import { sanityFetch } from "@/lib/sanity/live";
import {
  queryBlogPaths,
  queryBlogSlugPageData,
  queryRelatedPosts,
  querySettingsData,
} from "@/lib/sanity/query";
import { getSEOMetadata } from "@/lib/seo";
import type { BlogCardProps } from "@/types";

const expiredOffer = {
  slug: "flyball-hub-premium-august-offer-2026",
  title: "Flyball Hub Premium August 2026 offer (ended)",
  description:
    "This promotion ended on 31 August 2026. Eligible new teams could get 50% off their first three monthly Premium payments.",
};

const blogDateFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "long",
  day: "numeric",
});

async function fetchBlogSlugPageData(slug: string) {
  const data = await client.fetch(
    queryBlogSlugPageData,
    { slug: `/blog/${slug}` },
    { next: { revalidate: 300, tags: ["blog"] } },
  );
  if (!data || slug !== expiredOffer.slug) return { data };

  return {
    data: {
      ...data,
      title: expiredOffer.title,
      description: expiredOffer.description,
      seoTitle: expiredOffer.title,
      seoDescription: expiredOffer.description,
      richText: [],
    },
  };
}

async function fetchBlogPaths() {
  const slugs = await client.fetch(
    queryBlogPaths,
    {},
    { next: { revalidate: 300 } },
  );
  const paths: { slug: string }[] = [];
  for (const slug of slugs) {
    if (!slug) continue;
    const [, , path] = slug.split("/");
    if (path) paths.push({ slug: path });
  }
  return paths;
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { data } = await fetchBlogSlugPageData(slug);
  return getSEOMetadata(
    data
      ? {
          title: data?.seoTitle ?? data?.title ?? "",
          description: data?.seoDescription ?? data?.description ?? "",
          slug: data?.slug,
          contentId: data?._id,
          contentType: data?._type,
          ogImageUrl: getShareImageUrl(data?.seoImage, data?.image),
          pageType: "article",
          // Article-specific properties for Open Graph
          publishedTime: data?.publishedAt ?? data?._createdAt,
          modifiedTime: data?._updatedAt,
          author: data?.authors?.name,
        }
      : {},
  );
}

export async function generateStaticParams() {
  return await fetchBlogPaths();
}

function getRandomPosts(
  posts: BlogCardProps[] | null,
  count: number,
): BlogCardProps[] {
  if (!posts || posts.length === 0) return [];
  const shuffled = [...posts].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count);
}

export const revalidate = 300; // Revalidate blog posts every 5 minutes

export default async function BlogSlugPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const [{ data }, settings] = await Promise.all([
    fetchBlogSlugPageData(slug),
    client.fetch(querySettingsData, {}, { next: { revalidate: 300 } }),
  ]);
  if (!data) return notFound();

  // Fetch related posts (excluding current post)
  const { data: allPosts } = await sanityFetch({
    query: queryRelatedPosts,
    params: { currentId: data._id },
  });
  const relatedPosts = getRandomPosts(allPosts as BlogCardProps[] | null, 2);
  const { title, description, image, richText, authors, publishedAt } =
    data ?? {};
  const offerEnded = slug === expiredOffer.slug;

  const breadcrumbs = [
    { name: "Home", url: "/" },
    { name: "Blog", url: "/blog" },
    { name: title ?? "Article", url: data.slug ?? `/blog/${slug}` },
  ];

  return (
    <div className="container my-16 mx-auto px-4 md:px-6 ">
      <ArticleJsonLd article={data} settings={settings} />
      <BreadcrumbJsonLd items={breadcrumbs} />
      {data?.productList && data.productList.length > 0 && (
        <ItemListJsonLd products={data.productList} />
      )}
      {data?.howToSteps && data.howToSteps.length > 0 && (
        <HowToJsonLd
          title={data.title}
          description={data.description}
          slug={data.slug}
          steps={data.howToSteps}
        />
      )}
      <Breadcrumbs items={breadcrumbs} className="mb-8" />
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[1fr_300px]">
        <main id="main-content" tabIndex={-1} className="min-w-0">
          <header className="mb-8">
            <h1 className="mt-2 text-4xl font-bold">{title}</h1>
            <p className="mt-4 text-lg text-muted-foreground">{description}</p>
            {offerEnded && (
              <Link
                href="/pricing"
                className="mt-3 inline-block font-medium text-primary underline underline-offset-4"
              >
                See current Flyball Hub plans and pricing
              </Link>
            )}
            {authors && (
              <div className="mt-6 flex items-center gap-x-4">
                <div className="text-sm">
                  <p className="font-semibold">By {authors.name}</p>
                  <div className="flex items-center gap-x-2 text-muted-foreground">
                    {authors.position && (
                      <>
                        <span>{authors.position}</span>
                        <span aria-hidden="true">·</span>
                      </>
                    )}
                    {publishedAt && (
                      <time dateTime={publishedAt}>
                        {blogDateFormatter.format(new Date(publishedAt))}
                      </time>
                    )}
                  </div>
                </div>
              </div>
            )}
          </header>
          {image && !offerEnded && (
            <div className="mb-12">
              <SanityImage
                image={image}
                alt={image.alt ?? title}
                width={1200}
                loading="eager"
                priority
                fetchPriority="high"
                height={900}
                sizes="(max-width: 1024px) 100vw, 896px"
                className="rounded-lg h-auto w-full"
              />
            </div>
          )}
          {needsAffiliateDisclosure(richText) && (
            <p className="mb-6 text-sm italic text-muted-foreground">
              This post contains affiliate links, so we may earn a commission at
              no extra cost to you. As an Amazon Associate, Flyball Hub earns
              from qualifying purchases. Read{" "}
              <Link href="/affiliate-disclosure" className="underline">
                how we use affiliate links
              </Link>
              .
            </p>
          )}
          <RichText richText={richText ?? []} />
        </main>

        <div className="hidden lg:block">
          <div className="sticky top-30 rounded-lg ">
            <TableOfContent richText={richText} />
          </div>
        </div>
      </div>

      <RelatedPosts posts={relatedPosts} />
    </div>
  );
}
