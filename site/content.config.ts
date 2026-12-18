import { defineCollection, defineContentConfig, z } from "@nuxt/content";

export default defineContentConfig({
  collections: {
    docs: defineCollection({
      type: "page",
      source: "docs/**",
      schema: z.object({
        title: z.string(),
        description: z.string().optional(),
        category: z.string().optional(),
        icon: z.string().optional(),
        order: z.number().optional(),
      }),
    }),
  },
});
