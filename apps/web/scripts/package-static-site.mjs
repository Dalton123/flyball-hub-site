import { access, copyFile, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const output = ".static-site";
const app = ".next/server/app";
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const { routes } = await readJson(".next/prerender-manifest.json");

const required = ["/", "/advertise", "/blog", "/find-a-team", "/pricing", "/contact", "/public-events"];
for (const route of required) {
  if (!routes[route]) throw new Error(`Missing prerendered route: ${route}`);
}

await rm(output, { recursive: true, force: true });
await cp("public", output, { recursive: true });
await cp(".next/static", join(output, "_next/static"), { recursive: true });
await copyFile(join(app, "_not-found.html"), join(output, "404.html"));

const skipped = new Set(["/ad-test", "/_not-found", "/favicon.ico"]);
for (const [route, spec] of Object.entries(routes)) {
  if (skipped.has(route) || (spec.initialStatus && spec.initialStatus >= 400)) continue;
  if (!/^\/(?:[\w%.~/-]+)?$/.test(route) || route.split("/").includes("..")) {
    throw new Error(`Unexpected prerendered route: ${route}`);
  }
  const name = route === "/" ? "index" : route.slice(1);
  const isPage = Boolean(spec.dataRoute);
  const file = join(output, isPage ? `${name}.html` : name);
  await mkdir(dirname(file), { recursive: true });
  await copyFile(join(app, isPage ? `${name}.html` : `${name}.body`), file);
}

const sitemap = await readFile(join(output, "sitemap.xml"), "utf8");
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)]
  .map(([, location]) => new URL(location));
if (!urls.length || urls.some((url) => url.origin !== "https://www.flyballhub.com")) {
  throw new Error("The prerendered sitemap must use the Flyball Hub canonical hostname");
}
for (const { pathname } of urls) {
  const route = pathname === "/" ? "index" : pathname.slice(1);
  await access(join(output, `${route}.html`));
}

const { redirects } = await readJson(".next/routes-manifest.json");
const redirectsFile = redirects
  .filter(({ internal }) => !internal)
  .map(({ source, destination, statusCode }) => {
    if (!source.startsWith("/") || /[:*()\s]/.test(source) || /\s/.test(destination)) {
      throw new Error(`Unsupported static redirect: ${source}`);
    }
    return `${source} ${destination} ${statusCode === 308 ? 301 : 302}`;
  });
redirectsFile.push("/api/og /Flyball-Hub-Logo.png 302");
await writeFile(join(output, "_redirects"), redirectsFile.join("\n") + "\n");

const existingHeaders = await readFile(join(output, "_headers"), "utf8");
await writeFile(join(output, "_headers"), `${existingHeaders}
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Content-Security-Policy: frame-ancestors 'none'
https://flyball-hub-site-static.daltonwalsh123.workers.dev/*
  X-Robots-Tag: noindex, nofollow
`);
console.log(`Packaged ${urls.length} canonical URLs in ${output}.`);
