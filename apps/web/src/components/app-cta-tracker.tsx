"use client";

import { useEffect } from "react";
import { appCtaEvent, appCtaUrl } from "@/lib/app-cta-tracking";

type Gtag = (command: "event", name: string, payload: object) => void;

// Delegation covers CMS links as well as links rendered after client navigation.
export function AppCtaTracker() {
  useEffect(() => {
    const prepare = (anchor: HTMLAnchorElement) => {
      const section = anchor.closest(
        "[data-app-placement], section, nav, footer",
      );
      const placement =
        section?.getAttribute("data-app-placement") ||
        section?.getAttribute("aria-labelledby")?.replace(/-heading$/, "") ||
        section?.tagName.toLowerCase() ||
        "content";
      const url = appCtaUrl(
        anchor.href,
        placement,
        location.pathname,
        anchor.hasAttribute("data-app-store"),
      );
      if (url && anchor.href !== url) anchor.href = url;
      return url ? placement : null;
    };
    const prepareAll = () =>
      document.querySelectorAll<HTMLAnchorElement>("a[href]").forEach(prepare);
    const click = (event: MouseEvent) => {
      const anchor =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const placement = prepare(anchor);
      if (!placement) return;
      const gtag = (window as unknown as { gtag?: Gtag }).gtag;
      try {
        gtag?.(
          "event",
          "app_cta_click",
          appCtaEvent(anchor.href, placement, location.pathname),
        );
      } catch {
        /* navigation must still work */
      }
    };
    prepareAll();
    const observer = new MutationObserver(prepareAll);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("click", click, true);
    document.addEventListener("auxclick", click, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("click", click, true);
      document.removeEventListener("auxclick", click, true);
    };
  }, []);
  return null;
}
