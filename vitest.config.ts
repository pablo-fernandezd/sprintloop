import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // Vitest's 5 s default is a speed limit, not part of the oracle, and a busy runner hit it
    // (#117). action/vitest-locked.config.mjs sets the same for the locked-test job.
    testTimeout: 60_000,
  },
});
