import { fileURLToPath, URL } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import * as vueCompilerSfc from "vue/compiler-sfc";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";

/**
 * Prevents Vite's default HTML ErrorOverlay middleware from responding to `/api/*`
 * requests when the local Worker runtime throws a transport/proxy error.
 */
function apiJsonErrorPlugin(): Plugin {
  return {
    name: "yunus-api-json-errors",
    configureServer(server) {
      return () => {
        server.middlewares.use(
          (
            err: unknown,
            req: IncomingMessage,
            res: ServerResponse,
            next: (err?: unknown) => void
          ) => {
            if (!req.url?.startsWith("/api/")) {
              next(err);
              return;
            }
            if (res.headersSent) {
              return;
            }
            const message =
              err instanceof Error && err.message
                ? err.message
                : "Local Worker runtime error.";
            const payload = JSON.stringify({
              errors: [
                {
                  message,
                  extensions: { code: "WORKER_PROXY_ERROR" },
                },
              ],
            });
            res.statusCode = 502;
            res.setHeader("Content-Type", "application/json; charset=utf-8");
            res.setHeader("Cache-Control", "no-store");
            res.end(payload);
          }
        );
      };
    },
  };
}

export default defineConfig({
  plugins: [vue({ compiler: vueCompilerSfc }), tailwindcss(), cloudflare(), apiJsonErrorPlugin()],
  server: {
    hmr: {
      overlay: false,
    },
    watch: {
      ignored: ["**/.wrangler/**"],
    },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src/studio", import.meta.url)),
      "@shared": fileURLToPath(new URL("./src/shared", import.meta.url)),
    },
  },
});
