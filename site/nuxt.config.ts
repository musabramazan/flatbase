export default defineNuxtConfig({
  compatibilityDate: "2025-07-15",
  modules: ["@nuxt/ui", "@nuxt/content"],
  css: ["~/assets/css/main.css"],

  colorMode: {
    preference: "dark",
    fallback: "dark",
  },

  app: {
    head: {
      titleTemplate: "%s · Yunus",
      meta: [
        {
          name: "description",
          content:
            "Cloudflare-native headless CMS, Data Studio & Multi-Tenant BaaS on Workers, D1, R2, and Durable Objects.",
        },
      ],
      link: [
        {
          rel: "icon",
          type: "image/svg+xml",
          href: `${process.env.NUXT_APP_BASE_URL || "/"}favicon.svg`,
        },
      ],
    },
  },

  content: {
    build: {
      markdown: {
        highlight: {
          theme: {
            default: "github-light",
            dark: "github-dark",
          },
          langs: ["ts", "js", "json", "sql", "bash", "http", "yaml"],
        },
      },
    },
  },

  nitro: {
    prerender: {
      crawlLinks: true,
      routes: ["/", "/docs"],
    },
  },
});
