import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

export const collections = {
  docs: defineCollection({
    loader: glob({ pattern: "*.mdx", base: "./src/content/docs" }),
    schema: z.object({ title: z.string(), description: z.string(), group: z.enum(["Start", "Build requests", "Check and reuse", "Work with an agent", "Look things up"]), order: z.number() }),
  }),
};
