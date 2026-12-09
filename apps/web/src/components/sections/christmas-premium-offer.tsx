"use client";

import { Button } from "@workspace/ui/components/button";
import { useSyncExternalStore } from "react";

const offerEnabled = process.env.NEXT_PUBLIC_CHRISTMAS_OFFER_ENABLED === "true";
const offerClosesAt = Date.parse("2027-01-01T00:00:00Z");
const maxTimeout = 2_147_483_647;

function isOfferActive() {
  return offerEnabled && Date.now() < offerClosesAt;
}

function subscribeToOfferExpiry(onChange: () => void) {
  if (!offerEnabled) return () => {};

  let timeout: number | undefined;

  function checkExpiry() {
    window.clearTimeout(timeout);
    const remaining = offerClosesAt - Date.now();

    if (remaining <= 0) {
      onChange();
      return;
    }

    timeout = window.setTimeout(checkExpiry, Math.min(remaining, maxTimeout));
  }

  checkExpiry();
  document.addEventListener("visibilitychange", checkExpiry);

  return () => {
    window.clearTimeout(timeout);
    document.removeEventListener("visibilitychange", checkExpiry);
  };
}

// Keep the time-limited offer out of cached HTML.
const getServerSnapshot = () => false;

export function ChristmasPremiumOffer() {
  const showOffer = useSyncExternalStore(
    subscribeToOfferExpiry,
    isOfferActive,
    getServerSnapshot,
  );

  if (!showOffer) return null;

  return (
    <section
      data-app-placement="christmas-premium-offer"
      aria-labelledby="christmas-premium-offer"
      className="container mx-auto px-4 py-8 md:px-6 md:py-12"
    >
      <div className="grid gap-6 rounded-3xl border border-red-900/15 bg-linear-to-br from-red-50 to-card p-6 sm:p-8 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
        <div className="space-y-3">
          <h2 id="christmas-premium-offer" className="section-heading-compact">
            Christmas Premium offer
          </h2>
          <p className="text-lg">
            <strong>£2.99/month</strong> for your first three monthly Premium
            payments, then renews at £5.99/month (UK price).
          </p>
          <p className="max-w-prose text-muted-foreground">
            Available only in the web app for teams that have never subscribed.
            Eligible referrals still get a free first month through referral
            checkout. The two offers cannot be combined.
          </p>
          <p className="font-semibold text-red-900">
            Ends at 11:59 pm UK time on 31 December 2026.
          </p>
        </div>
        <div className="grid justify-items-start gap-2 md:max-w-52">
          <Button asChild size="lg" className="min-h-11">
            <a href="https://app.flyballhub.com/login">Open the web app</a>
          </Button>
          <p className="text-sm text-muted-foreground">
            Choose monthly Premium in your team&apos;s billing settings.
          </p>
        </div>
      </div>
    </section>
  );
}
