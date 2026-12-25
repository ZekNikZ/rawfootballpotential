import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./test/env.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // Each file creates its own database, so files can run side by side. Capped to stay clear of Postgres's
    // default 100 connections on machines with many cores.
    maxWorkers: 4,
  },
});
