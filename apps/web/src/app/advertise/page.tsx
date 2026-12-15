import { Mail } from "lucide-react";
import Image from "next/image";

import { getSEOMetadata } from "@/lib/seo";

const photo =
  "https://cdn.sanity.io/images/5dgblz32/production/11b73536d65c1e44c765283f5df8927e604e9198-1419x1000.webp";
const email = "hello@flyballhub.com";
const enquiry = `mailto:${email}?subject=Advertising%20with%20Flyball%20Hub`;
const message = [
  "Hi Dalton,",
  "",
  "Our business is ",
  "Our website is ",
  "We’d like to reach ",
  "Our ideal dates are ",
].join("\r\n");

export const metadata = getSEOMetadata({
  title: "Dog sport advertising and sponsorship",
  description:
    "Reach flyball teams, handlers and dog owners through clearly labelled website ads. Contact Flyball Hub for suitable pages, recent audience figures and a quote.",
  slug: "/advertise",
  ogImageUrl: `${photo}?w=1200&h=630&fit=crop&fm=jpg`,
  keywords: ["flyball advertising", "dog sport sponsorship"],
});

export default function AdvertisePage() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto max-w-6xl px-4 py-8 sm:px-6 md:py-12"
    >
      <header className="grid overflow-hidden rounded-3xl bg-[var(--field-dark)] text-primary-foreground sm:grid-cols-[1.12fr_1fr]">
        <div className="self-center p-6 sm:pr-0 md:py-12 md:pl-10 lg:py-16 lg:pl-14">
          <h1 className="text-4xl font-black leading-none tracking-tight md:text-5xl lg:text-6xl">
            Advertise with{" "}
            <span className="block text-[var(--action-lime)]">Flyball Hub</span>
          </h1>
          <p className="mt-5 max-w-md text-pretty leading-relaxed md:text-lg">
            Reach the people who run flyball clubs, train their dogs and travel
            to competitions.
          </p>
          <a
            className="mt-6 inline-flex min-h-12 items-center gap-3 rounded-full bg-[var(--action-lime)] px-6 py-3 font-extrabold text-secondary-foreground transition-colors hover:bg-white focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
            href={`${enquiry}&body=${encodeURIComponent(message)}`}
          >
            Get in touch <Mail className="size-5" aria-hidden="true" />
          </a>
        </div>
        <div className="relative order-first aspect-[2/1] sm:order-last sm:aspect-auto">
          <Image
            src={`${photo}?w=920&auto=format`}
            alt="A flyball dog pushing off the box with a tennis ball."
            fill
            priority
            className="object-cover object-[84%_50%]"
          />
          <div className="absolute inset-0 bg-linear-to-t from-[var(--field-dark)] to-transparent to-35% sm:bg-linear-to-r" />
        </div>
      </header>
      <div className="mx-auto mt-10 max-w-3xl space-y-9 text-pretty leading-relaxed md:my-14 md:text-lg">
        <section>
          <h2 className="mb-3 text-2xl font-extrabold tracking-tight sm:text-3xl">
            Where could your ad appear?
          </h2>
          <p>
            We offer website sponsorship on guides that fit your business. For
            example, a tug toy ad could sit beside advice on training rewards,
            or a travel crate ad could feature in our first tournament guide.
          </p>
        </section>
        <section>
          <h2 className="mb-3 text-2xl font-extrabold tracking-tight sm:text-3xl">
            Tell us who you want to reach
          </h2>
          <p>
            Email{" "}
            <a
              className="font-bold text-primary underline underline-offset-4"
              href={enquiry}
            >
              {email}
            </a>{" "}
            with your website, ideal audience and preferred dates. We’ll suggest
            suitable pages and share recent traffic figures and a quote. Once
            your ad has run, we’ll share the views and clicks we recorded.
          </p>
        </section>
        <p className="border-t border-primary/20 pt-6 text-base">
          <strong>Suggesting a product for review?</strong>{" "}
          <a
            className="font-bold text-primary underline underline-offset-4"
            href={`mailto:${email}?subject=Product%20suggestion`}
          >
            Send us a suggestion
          </a>
          . We label all ads clearly and choose our recommendations
          independently.
        </p>
      </div>
    </main>
  );
}
