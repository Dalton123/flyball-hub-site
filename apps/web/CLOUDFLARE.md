# Restore the static marketing site

The public site uses Workers Static Assets. The production Worker is `flyball-hub-site-static`. The `www.flyballhub.com/*` route serves the static build from the personal Cloudflare account. The existing `www` CNAME remains in place with Cloudflare proxying enabled.

Install the workspace dependencies from the repository root. From `apps/web`, load the public Sanity settings and the Sanity read token into the build environment, then run:

```sh
NEXT_PUBLIC_SITE_URL=https://www.flyballhub.com NEXT_PUBLIC_STATIC_SITE=true pnpm build
node scripts/package-static-site.mjs
pnpm exec wrangler deploy --config wrangler.static.jsonc --no-autoconfig
```

The packager checks that every canonical URL in the sitemap has a prerendered page. It publishes the static pages, browser assets and mobile association files. The contact page links to email, the events page shows a snapshot, and publishing changes in Sanity requires a rebuild. The workers.dev address sends a `noindex` header.

The OpenNext configuration is the separate full-site preview. It has no production route. Its dynamic handlers exceeded the Workers Free runtime limit during testing.
