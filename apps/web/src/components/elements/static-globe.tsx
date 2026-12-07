export function StaticGlobe() {
  return (
    // Cloudflare serves these pre-sized assets without a Next.js image loader.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src="/images/globe-placeholder.webp"
      srcSet="/images/globe-placeholder-440.webp 440w, /images/globe-placeholder-720.webp 720w, /images/globe-placeholder.webp 1200w"
      sizes="(min-width: 64rem) 600px, (min-width: 22rem) 220px, 63vw"
      width={1200}
      height={1200}
      alt=""
      fetchPriority="high"
      className="aspect-square w-[70%]! max-w-55! object-contain! lg:w-full! lg:max-w-150!"
    />
  );
}
