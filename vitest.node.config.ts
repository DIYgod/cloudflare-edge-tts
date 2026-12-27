import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The tests of the Worker once more, against the service as it is on Node, and
// those of that layer
export default defineConfig({
  resolve: {
    alias: {
      "cloudflare:test": fileURLToPath(
        new URL("./test/node/platform.ts", import.meta.url)
      ),
    },
  },
  test: {
    include: ["test/**/*.spec.ts"],
    setupFiles: ["test/node/through-node.ts"],
  },
});
