import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { to } from "../site";

/** Every page, for search engines. */
export const GET: APIRoute = async ({ site }) => {
  const under = async (name: "docs" | "compare") => (await getCollection(name)).filter((p) => p.id !== "index").map((p) => `${name}/${p.id}/`);
  const paths = ["", "mcp/", "docs/", ...(await under("docs")), "compare/", ...(await under("compare"))];
  const urls = paths.map((p) => `<url><loc>${new URL(to(p), site)}</loc></url>`).join("");
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, { headers: { "content-type": "application/xml" } });
};
