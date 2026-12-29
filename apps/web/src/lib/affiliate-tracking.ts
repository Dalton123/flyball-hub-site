export interface AffiliateClickInput {
  affiliateProgram: string;
  affiliateMerchant: string;
  affiliatePlacementId: string;
  linkText: string;
  linkUrl: string;
  pagePath: string;
}

export interface AffiliateClickEvent {
  eventName: "affiliate_click";
  payload: {
    affiliate_program: string;
    merchant: string;
    placement_id: string;
    link_text: string;
    link_url: string;
    link_domain: string;
    page_path: string;
  };
}

export interface AffiliateLinkCandidate {
  href?: string;
  isAffiliate?: boolean;
  affiliateProgram?: string;
  affiliateMerchant?: string;
  affiliatePlacementId?: string;
}

export function isTrackableAffiliateLink(
  candidate: AffiliateLinkCandidate,
): candidate is Required<AffiliateLinkCandidate> {
  if (
    candidate.isAffiliate !== true ||
    !candidate.href ||
    !candidate.affiliateProgram ||
    !candidate.affiliateMerchant ||
    !candidate.affiliatePlacementId
  ) {
    return false;
  }

  try {
    const url = new URL(candidate.href);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    return false;
  }
}

const AMAZON_HOST = /(^|\.)amazon\.(com?\.)?[a-z]{2,3}$/;

/** An Amazon link earns commission when it carries an Associates tag. */
export function isAmazonAffiliateUrl(href: string | undefined): boolean {
  if (!href) return false;
  try {
    const url = new URL(href);
    return AMAZON_HOST.test(url.hostname) && url.searchParams.has("tag");
  } catch {
    return false;
  }
}

/**
 * Fills in the affiliate details editors rarely set by hand on Amazon links.
 * Details set in Sanity win.
 */
export function withAmazonAffiliateDefaults(
  candidate: AffiliateLinkCandidate,
): AffiliateLinkCandidate {
  if (!isAmazonAffiliateUrl(candidate.href)) return candidate;
  return {
    href: candidate.href,
    isAffiliate: true,
    affiliateProgram: candidate.affiliateProgram || "amazon-associates",
    affiliateMerchant: candidate.affiliateMerchant || "Amazon UK",
    affiliatePlacementId: candidate.affiliatePlacementId || "inline",
  };
}

interface DisclosureBlock {
  children?: { text?: string }[] | null;
  markDefs?: { href?: string | null; isAffiliate?: boolean | null }[] | null;
}

/** True when a post has paid links but its own copy never says so. */
export function needsAffiliateDisclosure(
  blocks: readonly unknown[] | null | undefined,
): boolean {
  let hasAffiliateLink = false;
  for (const block of (blocks ?? []) as DisclosureBlock[]) {
    const text = (block.children ?? []).map((c) => c.text ?? "").join("");
    if (/affiliate links?|commission|amazon associate/i.test(text))
      return false;
    hasAffiliateLink ||= (block.markDefs ?? []).some(
      (mark) =>
        mark.isAffiliate === true ||
        isAmazonAffiliateUrl(mark.href ?? undefined),
    );
  }
  return hasAffiliateLink;
}

export interface ExternalLinkRelInput {
  isAffiliate: boolean;
  openInNewTab: boolean;
}

export function getExternalLinkRel({
  isAffiliate,
  openInNewTab,
}: ExternalLinkRelInput): string | undefined {
  const values = [
    isAffiliate ? "sponsored" : null,
    openInNewTab ? "noopener" : null,
    openInNewTab ? "noreferrer" : null,
  ].filter(Boolean);

  return values.length > 0 ? values.join(" ") : undefined;
}

export type GtagEventSender = (
  command: "event",
  eventName: string,
  payload: AffiliateClickEvent["payload"],
) => void;

export function trackAffiliateClick(
  gtag: GtagEventSender | undefined,
  input: AffiliateClickInput,
): boolean {
  if (!gtag) return false;

  try {
    const event = buildAffiliateClickEvent(input);
    gtag("event", event.eventName, event.payload);
    return true;
  } catch {
    return false;
  }
}

export function buildAffiliateClickEvent(
  input: AffiliateClickInput,
): AffiliateClickEvent {
  const url = new URL(input.linkUrl);

  return {
    eventName: "affiliate_click",
    payload: {
      affiliate_program: input.affiliateProgram,
      merchant: input.affiliateMerchant,
      placement_id: input.affiliatePlacementId,
      link_text: input.linkText,
      link_url: `${url.origin}${url.pathname}`,
      link_domain: url.hostname,
      page_path: input.pagePath,
    },
  };
}
