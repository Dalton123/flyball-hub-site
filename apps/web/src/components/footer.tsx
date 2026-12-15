import Link from "next/link";
import Script from "next/script";

import { SponsorSupportStrip } from "@/components/elements/sponsor-support-strip";
import { sanityFetch } from "@/lib/sanity/live";
import {
  queryFooterData,
  queryGlobalSeoSettings,
  querySitewideSponsors,
} from "@/lib/sanity/query";
import type {
  QueryFooterDataResult,
  QueryGlobalSeoSettingsResult,
} from "@/lib/sanity/sanity.types";

import { Logo } from "./logo";
import {
  FacebookIcon,
  InstagramIcon,
  LinkedinIcon,
  XIcon,
  YoutubeIcon,
} from "./social-icons";

interface SocialLinksProps {
  data: NonNullable<QueryGlobalSeoSettingsResult>["socialLinks"];
}

interface FooterProps {
  data: NonNullable<QueryFooterDataResult>;
  settingsData: NonNullable<QueryGlobalSeoSettingsResult>;
}

export async function FooterServer() {
  const [response, settingsResponse, sponsorResponse] = await Promise.all([
    sanityFetch({
      query: queryFooterData,
    }),
    sanityFetch({
      query: queryGlobalSeoSettings,
    }),
    sanityFetch({
      query: querySitewideSponsors,
    }),
  ]);

  if (!response?.data || !settingsResponse?.data) return <FooterSkeleton />;

  // Check if footer should be shown
  if (settingsResponse.data.showFooter === false) {
    return null;
  }

  const sponsors = sponsorResponse.data;

  return (
    <>
      {sponsors?.length ? (
        <SponsorSupportStrip sponsors={sponsors} initialTime={Date.now()} />
      ) : null}
      <Footer data={response.data} settingsData={settingsResponse.data} />
    </>
  );
}

function SocialLinks({ data }: SocialLinksProps) {
  if (!data) return null;

  const { facebook, twitter, instagram, youtube, linkedin } = data;

  const socialLinks = [
    {
      url: instagram,
      Icon: InstagramIcon,
      label: "Follow us on Instagram",
    },
    {
      url: facebook,
      Icon: FacebookIcon,
      label: "Follow us on Facebook",
    },
    { url: twitter, Icon: XIcon, label: "Follow us on X" },
    {
      url: linkedin,
      Icon: LinkedinIcon,
      label: "Follow us on LinkedIn",
    },
    {
      url: youtube,
      Icon: YoutubeIcon,
      label: "Subscribe to our YouTube channel",
    },
  ].filter((link) => link.url);

  return (
    <ul className="flex items-center space-x-4 text-primary-foreground/70">
      {socialLinks.map(({ url, Icon, label }, index) => (
        <li
          key={`social-link-${url}-${index.toString()}`}
          className="rounded-full border border-white/10 bg-white/[0.06] p-2 font-medium transition-colors hover:bg-secondary hover:text-secondary-foreground"
        >
          <Link
            href={url ?? "#"}
            target="_blank"
            prefetch={false}
            rel="noopener noreferrer"
            aria-label={label}
          >
            <Icon className="fill-current" />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function FooterSkeleton() {
  return (
    <footer className="mt-16 pb-8">
      <section className="container mx-auto px-4 md:px-6">
        <div className="h-[500px] lg:h-auto">
          <div className="flex flex-col items-center justify-between gap-10 text-center lg:flex-row lg:text-left">
            <div className="flex w-full max-w-96 shrink flex-col items-center justify-between gap-6 lg:items-start">
              <div>
                <span className="flex items-center justify-center gap-4 lg:justify-start">
                  <div className="h-[40px] w-[80px] bg-muted rounded animate-pulse" />
                </span>
                <div className="mt-6 h-16 w-full bg-muted rounded animate-pulse" />
              </div>
              <div className="flex items-center space-x-6">
                {[1, 2, 3, 4, 5].map((i) => (
                  <div
                    key={i}
                    className="h-6 w-6 bg-muted rounded animate-pulse"
                  />
                ))}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-6 lg:gap-20">
              {[1, 2, 3].map((col) => (
                <div key={col}>
                  <div className="mb-6 h-6 w-24 bg-muted rounded animate-pulse" />
                  <div className="space-y-4">
                    {[1, 2, 3, 4].map((item) => (
                      <div
                        key={item}
                        className="h-4 w-full bg-muted rounded animate-pulse"
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="mt-20 flex flex-col justify-between gap-4 border-t pt-8 text-center lg:flex-row lg:items-center lg:text-left">
            <div className="h-4 w-48 bg-muted rounded animate-pulse" />
            <div className="flex justify-center gap-4 lg:justify-start">
              <div className="h-4 w-32 bg-muted rounded animate-pulse" />
              <div className="h-4 w-24 bg-muted rounded animate-pulse" />
            </div>
          </div>
        </div>
      </section>
    </footer>
  );
}

function Footer({ data, settingsData }: FooterProps) {
  const { subtitle, columns } = data;
  const { siteTitle, logo, socialLinks } = settingsData;
  const year = new Date().getFullYear();

  return (
    <footer className="sport-panel mt-0 pb-8 pt-16 text-primary-foreground md:pt-20">
      <section className="container mx-auto">
        <div>
          <div className="flex flex-col items-center justify-between gap-10 text-center lg:flex-row lg:text-left mx-auto max-w-7xl px-4 md:px-6">
            <div className="flex w-full max-w-96 shrink flex-col items-center justify-between gap-6 md:gap-8 lg:items-start">
              <div>
                <span className="flex items-center justify-center gap-4 lg:justify-start">
                  <Logo alt={siteTitle} priority image={logo} />
                </span>
                {subtitle && (
                  <p className="mt-6 text-sm leading-6 text-primary-foreground/70">
                    {subtitle}
                  </p>
                )}
              </div>
              {socialLinks && <SocialLinks data={socialLinks} />}
            </div>
            {Array.isArray(columns) && columns?.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6 lg:gap-28 lg:mr-20">
                {columns.map((column, index) => (
                  <div key={`column-${column?._key}-${index}`}>
                    <h3 className="mb-6 text-xs font-black uppercase tracking-[0.14em] text-secondary">
                      {column?.title}
                    </h3>
                    {column?.links && column?.links?.length > 0 && (
                      <ul className="space-y-4 text-sm text-primary-foreground/70">
                        {column?.links?.map((link, index) => (
                          <li
                            key={`${link?._key}-${index}-column-${column?._key}`}
                            className="font-medium transition-colors hover:text-secondary"
                          >
                            <Link
                              href={link.href ?? "#"}
                              target={link.openInNewTab ? "_blank" : undefined}
                              rel={
                                link.openInNewTab
                                  ? "noopener noreferrer"
                                  : undefined
                              }
                            >
                              {link.name}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="mt-20 border-t border-white/10 pt-8">
            <div className="flex flex-col justify-between gap-4  text-center text-sm font-normal text-primary-foreground/60 lg:flex-row lg:items-center lg:text-left mx-auto max-w-7xl px-4 md:px-6">
              <div className="flex flex-col items-center gap-4 md:gap-2 lg:items-start">
                <p>
                  © {year} {siteTitle}. All rights reserved.
                </p>
                <a
                  className="copyrighted-badge"
                  title="Copyrighted.com Registered &amp; Protected"
                  target="_blank"
                  rel="noopener noreferrer"
                  href="https://app.copyrighted.com/website/aJWdIX7UbvTht2VR/"
                >
                  <img
                    alt="Copyrighted.com Registered &amp; Protected"
                    width={125}
                    height={25}
                    srcSet="https://static.copyrighted.com/badges/125x25/01_1_2x.png 2x"
                    src="https://static.copyrighted.com/badges/125x25/01_1.png"
                    style={{ border: 0 }}
                  />
                </a>
                <Script
                  src="https://static.copyrighted.com/badges/helper.js"
                  strategy="lazyOnload"
                />
              </div>
              <ul className="flex flex-wrap justify-center gap-4 lg:justify-start">
                {/* Footer nav links — keep in sync with sitemap */}
                <li className="hover:text-secondary">
                  <Link href="/advertise">Advertise with Flyball Hub</Link>
                </li>
                <li className="hover:text-secondary">
                  <Link href="/faqs">FAQs</Link>
                </li>
                <li className="hover:text-secondary">
                  <Link href="/terms">Terms and Conditions</Link>
                </li>
                <li className="hover:text-secondary">
                  <Link href="/privacy-policy">Privacy Policy</Link>
                </li>
                <li className="hover:text-secondary">
                  <Link href="/cookie-policy">Cookie Policy</Link>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </section>
    </footer>
  );
}
