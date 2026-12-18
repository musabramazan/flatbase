import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 15000,
  },
  resolve: {
    alias: {
      "@": path.join(rootDir, "src/studio"),
      "@shared": path.join(rootDir, "src/shared"),
      "cloudflare:workers": path.join(rootDir, "tests/__mocks__/cloudflare-workers.ts"),
    },
  },
});
