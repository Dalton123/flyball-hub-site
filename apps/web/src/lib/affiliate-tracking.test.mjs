import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAffiliateClickEvent,
  getExternalLinkRel,
  isTrackableAffiliateLink,
  needsAffiliateDisclosure,
  trackAffiliateClick,
  withAmazonAffiliateDefaults,
} from "./affiliate-tracking.ts";

test("builds a complete affiliate click event", () => {
  assert.deepEqual(
    buildAffiliateClickEvent({
      affiliateProgram: "awin",
      affiliateMerchant: "PitPat",
      affiliatePlacementId: "gps-trackers-pitpat-primary",
      linkText: "Check PitPat prices",
      linkUrl:
        "https://www.awin1.com/cread.php?clickref=gps-trackers-pitpat-primary",
      pagePath: "/blog/best-dog-gps-trackers-uk",
    }),
    {
      eventName: "affiliate_click",
      payload: {
        affiliate_program: "awin",
        merchant: "PitPat",
        placement_id: "gps-trackers-pitpat-primary",
        link_text: "Check PitPat prices",
        link_url: "https://www.awin1.com/cread.php",
        link_domain: "www.awin1.com",
        page_path: "/blog/best-dog-gps-trackers-uk",
      },
    },
  );
});

test("marks affiliate links as sponsored", () => {
  assert.equal(
    getExternalLinkRel({ isAffiliate: true, openInNewTab: true }),
    "sponsored noopener noreferrer",
  );
});

test("sends the affiliate click event to gtag", () => {
  const calls = [];
  const sent = trackAffiliateClick((...args) => calls.push(args), {
    affiliateProgram: "awin",
    affiliateMerchant: "PitPat",
    affiliatePlacementId: "gps-trackers-pitpat-primary",
    linkText: "Check PitPat prices",
    linkUrl:
      "https://www.awin1.com/cread.php?clickref=gps-trackers-pitpat-primary",
    pagePath: "/blog/best-dog-gps-trackers-uk",
  });

  assert.equal(sent, true);
  assert.deepEqual(calls, [
    [
      "event",
      "affiliate_click",
      {
        affiliate_program: "awin",
        merchant: "PitPat",
        placement_id: "gps-trackers-pitpat-primary",
        link_text: "Check PitPat prices",
        link_url: "https://www.awin1.com/cread.php",
        link_domain: "www.awin1.com",
        page_path: "/blog/best-dog-gps-trackers-uk",
      },
    ],
  ]);
});

test("does not track stale affiliate metadata on internal links", () => {
  assert.equal(
    isTrackableAffiliateLink({
      href: "/blog/best-dog-gps-trackers-uk",
      isAffiliate: true,
      affiliateProgram: "awin",
      affiliateMerchant: "PitPat",
      affiliatePlacementId: "gps-trackers-pitpat-primary",
    }),
    false,
  );
});

test("does not send malformed affiliate URLs", () => {
  const calls = [];
  const sent = trackAffiliateClick((...args) => calls.push(args), {
    affiliateProgram: "awin",
    affiliateMerchant: "PitPat",
    affiliatePlacementId: "gps-trackers-pitpat-primary",
    linkText: "Check PitPat prices",
    linkUrl: "not-a-url",
    pagePath: "/blog/best-dog-gps-trackers-uk",
  });

  assert.equal(sent, false);
  assert.deepEqual(calls, []);
});

const amazon = "https://www.amazon.co.uk/s?k=tug+toy&tag=flyballhub-21";

test("treats a tagged Amazon link as a trackable affiliate link", () => {
  assert.equal(
    isTrackableAffiliateLink(withAmazonAffiliateDefaults({ href: amazon })),
    true,
  );
  const own = withAmazonAffiliateDefaults({
    href: amazon,
    affiliatePlacementId: "hero",
  });
  assert.equal(own.affiliatePlacementId, "hero");
});

test("leaves untagged, lookalike and internal links alone", () => {
  for (const href of [
    "https://www.amazon.co.uk/dp/B000",
    "https://amazon.co.uk.example.com/?tag=x",
    "https://notamazon.com/?tag=x",
    "/blog/training",
    undefined,
  ]) {
    assert.equal(
      isTrackableAffiliateLink(withAmazonAffiliateDefaults({ href })),
      false,
    );
  }
});

test("asks for a disclosure only when paid links go unmentioned", () => {
  const linked = { children: [{ text: "Tug" }], markDefs: [{ href: amazon }] };
  const line = { children: [{ text: "We may earn a small commission." }] };
  assert.equal(needsAffiliateDisclosure([linked]), true);
  assert.equal(needsAffiliateDisclosure([linked, line]), false);
  assert.equal(needsAffiliateDisclosure([{ _type: "image" }]), false);
  assert.equal(needsAffiliateDisclosure(null), false);
});
