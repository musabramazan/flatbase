export default defineNuxtConfig({
  compatibilityDate: "2025-07-15",
  modules: ["@nuxt/ui", "@nuxt/content"],
  css: ["~/assets/css/main.css"],

  ui: {
    fonts: false,
  },

  colorMode: {
    preference: "dark",
    fallback: "dark",
  },

  app: {
    head: {
      titleTemplate: "%s · Flatbase",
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
        {
          rel: "preconnect",
          href: "https://fonts.googleapis.com",
        },
        {
          rel: "preconnect",
          href: "https://fonts.gstatic.com",
          crossorigin: "",
        },
        {
          rel: "stylesheet",
          href: "https://fonts.googleapis.com/css2?family=Doto:wght@600;700&family=Instrument+Sans:wght@400;500;600;700&family=Red+Hat+Mono:wght@400;500&display=swap",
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
