import { defineConfig } from "vitest/config";

// Unit tests that need no running Worker. The end-to-end suite has its own config.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
  },
});
