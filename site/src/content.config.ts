import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

export const collections = {
  docs: defineCollection({
    loader: glob({ pattern: "*.mdx", base: "./src/content/docs" }),
    schema: z.object({ title: z.string(), description: z.string(), group: z.enum(["Start", "Build requests", "Check and reuse", "Work with an agent", "Look things up"]), order: z.number() }),
  }),
  compare: defineCollection({
    loader: glob({ pattern: "*.mdx", base: "./src/content/compare" }),
    // One key per row of the tables. `sources` are the maker's own pages the facts came from.
    schema: z.object({
      name: z.string(), title: z.string(), description: z.string(), order: z.number(), best: z.string(),
      facts: z.object({ price: z.string(), account: z.string(), storage: z.string(), source: z.string(), agent: z.string(), requests: z.string(), tests: z.string(), team: z.string() }),
      sources: z.array(z.object({ label: z.string(), href: z.url() })),
    }),
  }),
};
