export type AppClick = {
  placement: string;
  page_path: string;
  destination: string;
};

export function appCtaUrl(
  href: string,
  placement: string,
  pagePath: string,
  store = false,
): string | null {
  try {
    const url = new URL(href);
    const host = url.hostname.toLowerCase();
    const app =
      host.endsWith(".flyballhub.com") &&
      !["www.flyballhub.com", "flyballhub.com"].includes(host);
    const appStore =
      (host === "apps.apple.com" &&
        (store || /\/id6758558781(?:\/|$)/.test(url.pathname))) ||
      (host === "play.google.com" &&
        (store || url.searchParams.get("id") === "com.flyballhub.app"));
    if (!["http:", "https:"].includes(url.protocol) || (!app && !appStore))
      return null;
    url.searchParams.set("utm_source", "flyballhub.com");
    url.searchParams.set("utm_medium", placement);
    url.searchParams.set(
      "utm_campaign",
      pagePath.split("/").filter(Boolean).join("-") || "home",
    );
    return url.toString();
  } catch {
    return null;
  }
}

export function appCtaEvent(
  href: string,
  placement: string,
  pagePath: string,
): AppClick {
  const url = new URL(href);
  return {
    placement,
    page_path: pagePath,
    destination: `${url.origin}${url.pathname}`,
  };
}
