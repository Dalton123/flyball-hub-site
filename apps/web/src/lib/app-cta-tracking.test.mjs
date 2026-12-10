import test from "node:test";
import assert from "node:assert/strict";
import { appCtaEvent, appCtaUrl } from "./app-cta-tracking.ts";

test("adds attribution without losing parameters or fragments", () => {
  const url = new URL(
    appCtaUrl(
      "https://app.flyballhub.com/login?next=team#top",
      "app-promo",
      "/blog/dogs",
    ),
  );
  assert.equal(url.searchParams.get("next"), "team");
  assert.equal(url.searchParams.get("utm_source"), "flyballhub.com");
  assert.equal(url.searchParams.get("utm_medium"), "app-promo");
  assert.equal(url.searchParams.get("utm_campaign"), "blog-dogs");
  assert.equal(url.hash, "#top");
});
test("recognises team and marked store links but not unrelated sites", () => {
  assert.ok(appCtaUrl("https://team.flyballhub.com/t/team", "section", "/"));
  assert.ok(
    appCtaUrl("https://apps.apple.com/app/id123", "app-promo", "/", true),
  );
  assert.ok(
    appCtaUrl(
      "https://apps.apple.com/gb/app/flyball-hub/id6758558781",
      "section",
      "/",
    ),
  );
  assert.ok(
    appCtaUrl(
      "https://play.google.com/store/apps/details?id=com.flyballhub.app",
      "section",
      "/",
    ),
  );
  assert.equal(
    appCtaUrl("https://apps.apple.com/app/id123", "section", "/"),
    null,
  );
  assert.equal(appCtaUrl("https://www.flyballhub.com/", "section", "/"), null);
  assert.equal(
    appCtaUrl("https://flyballhub.com.evil.test/", "section", "/"),
    null,
  );
});
test("event strips query parameters", () => {
  assert.deepEqual(
    appCtaEvent(
      "https://app.flyballhub.com/login?token=secret",
      "hero",
      "/blog/a",
    ),
    {
      placement: "hero",
      page_path: "/blog/a",
      destination: "https://app.flyballhub.com/login",
    },
  );
});
