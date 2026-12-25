import type { SanityImageSource } from "@sanity/asset-utils";
import createImageUrlBuilder from "@sanity/image-url";
import { createClient } from "next-sanity";

import { apiVersion, dataset, projectId, studioUrl } from "../../config";

export const client = createClient({
  projectId,
  dataset,
  apiVersion,
  useCdn: process.env.NODE_ENV === "production",
  perspective: "published",
  stega: {
    studioUrl,
    // Stega disabled — not using Visual Editing. Zero-width chars are
    // stripped at the fetch layer by deepCleanStrings() instead.
    enabled: false,
  },
});

const imageBuilder = createImageUrlBuilder({
  projectId: projectId,
  dataset: dataset,
});

export const urlFor = (source: SanityImageSource) =>
  imageBuilder.image(source).auto("format").fit("max").format("webp");

export type ShareImageSource = {
  id?: string | null;
  asset?: { _ref?: string } | null;
  crop?: unknown;
  hotspot?: { x?: number; y?: number } | null;
} | null;

/**
 * 1200x630 JPEG for link previews, cropped around the editor's focal point.
 * Takes the first image with an asset, so pass a page's share image before its hero.
 */
export function getShareImageUrl(
  ...images: (ShareImageSource | undefined)[]
): string | undefined {
  for (const image of images) {
    // Queries that use `imageFields` return the asset ref as `id`.
    const ref = image?.id ?? image?.asset?._ref;
    if (!image || !ref) continue;
    return imageBuilder
      .image({
        asset: { _ref: ref },
        ...(image.crop ? { crop: image.crop } : {}),
        // Only the centre affects a fixed-size crop. Without one set, favour the
        // upper part so square and portrait photos keep the dog's head.
        hotspot: {
          x: image.hotspot?.x ?? 0.5,
          y: image.hotspot?.y ?? 0.35,
          width: 0,
          height: 0,
        },
      } as SanityImageSource)
      .size(1200, 630)
      .fit("crop")
      .format("jpg")
      .quality(85)
      .url();
  }
  return undefined;
}
