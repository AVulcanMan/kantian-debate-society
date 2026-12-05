import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts", "test/**/*.test.js", "tests/**/*.test.ts", "src/**/*.test.ts"],
  },
});
