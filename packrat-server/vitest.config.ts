// this configures the test runner. It selects the separate tests directory and controls how tests run so server,
// browser, and shared test code use the expected environment.

import { defineConfig } from "vitest/config";
import * as path from "node:path";

export default defineConfig({
  resolve: {
    alias: [
      { find: "@/tests", replacement: path.resolve(__dirname, "tests") },
      { find: "@/public", replacement: path.resolve(__dirname, "ui", "public") },
      { find: "@", replacement: path.resolve(__dirname, "src") },
    ],
  },
  test: {
    include: ["tests/**/*.test.{ts,js}"],
    fileParallelism: false,
  },
});
