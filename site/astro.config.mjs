import mdx from "@astrojs/mdx";
import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://sanzgrapher.github.io",
  base: "/inpost",
  trailingSlash: "always",
  integrations: [mdx()],
  markdown: { shikiConfig: { theme: "github-dark-default" } },
});
