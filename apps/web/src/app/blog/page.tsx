import { notFound } from "next/navigation";

import { BlogCard, BlogHeader, FeaturedBlogCard } from "@/components/blog-card";
import { PageBuilder } from "@/components/pagebuilder";
import { client, getShareImageUrl } from "@/lib/sanity/client";
import { queryBlogIndexPageData } from "@/lib/sanity/query";
import type { QueryBlogIndexPageDataResult } from "@/lib/sanity/sanity.types";
import { getSEOMetadata } from "@/lib/seo";

export const revalidate = 300; // Revalidate blog index every 5 minutes

export async function generateMetadata() {
  const result = await client.fetch(
    queryBlogIndexPageData,
    {},
    { next: { revalidate: 300, tags: ["blogIndex"] } },
  );
  return getSEOMetadata(
    result
      ? {
          title: result?.title ?? result?.seoTitle ?? "",
          description: result?.description ?? result?.seoDescription ?? "",
          slug: result?.slug,
          contentId: result?._id,
          contentType: result?._type,
          ogImageUrl: getShareImageUrl(result?.seoImage),
        }
      : {},
  );
}

export default async function BlogIndexPage() {
  const result = await client.fetch(
    queryBlogIndexPageData,
    {},
    { next: { revalidate: 300, tags: ["blog", "blogIndex"] } },
  );

  if (!result) notFound();

  const {
    blogs = [],
    title,
    description,
    pageBuilder = [],
    _id,
    _type,
    displayFeaturedBlogs,
    featuredBlogsCount,
  } = result;

  const validFeaturedBlogsCount = featuredBlogsCount
    ? Number.parseInt(featuredBlogsCount)
    : 0;

  if (!blogs.length) {
    return (
      <main
        id="main-content"
        tabIndex={-1}
        className="container my-16 mx-auto px-4 md:px-6"
      >
        <BlogHeader title={title} description={description} />
        <div className="text-center py-12">
          <p className="text-muted-foreground">
            No blog posts available at the moment.
          </p>
        </div>
        {pageBuilder && pageBuilder.length > 0 && (
          <PageBuilder
            as="div"
            pageBuilder={pageBuilder}
            id={_id}
            type={_type}
          />
        )}
      </main>
    );
  }

  const shouldDisplayFeaturedBlogs =
    displayFeaturedBlogs && validFeaturedBlogsCount > 0;

  type BlogItem = NonNullable<QueryBlogIndexPageDataResult>["blogs"][number];

  const featuredBlogs = shouldDisplayFeaturedBlogs
    ? blogs.slice(0, validFeaturedBlogsCount)
    : [];
  const remainingBlogs = shouldDisplayFeaturedBlogs
    ? blogs.slice(validFeaturedBlogsCount)
    : blogs;

  return (
    <main id="main-content" tabIndex={-1} className="bg-background">
      <div className="container my-16 mx-auto px-4 md:px-6">
        <BlogHeader title={title} description={description} />

        {featuredBlogs.length > 0 && (
          <div className="mx-auto mt-8 sm:mt-12 md:mt-16 mb-12 lg:mb-20 grid grid-cols-1 gap-8 md:gap-12">
            {featuredBlogs.map((blog: BlogItem) => (
              <FeaturedBlogCard key={blog._id} blog={blog} />
            ))}
          </div>
        )}

        {remainingBlogs.length > 0 && (
          <div className="grid grid-cols-1 gap-8 md:gap-12 lg:grid-cols-2 mt-8">
            {remainingBlogs.map((blog: BlogItem, index: number) => (
              <BlogCard key={blog._id} blog={blog} eager={index < 3} />
            ))}
          </div>
        )}
      </div>

      {pageBuilder && pageBuilder.length > 0 && (
        <PageBuilder as="div" pageBuilder={pageBuilder} id={_id} type={_type} />
      )}
    </main>
  );
}
