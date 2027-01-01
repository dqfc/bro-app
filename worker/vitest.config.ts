import { defineConfig } from "vitest/config";

const shared = { globalSetup: "./test/setup.ts", fileParallelism: false, testTimeout: 15_000 };

export default defineConfig({
  test: {
    projects: [
      { test: { ...shared, name: "main", exclude: ["test/apps.test.ts", "**/node_modules/**"] } },
      { test: { ...shared, name: "apps", include: ["test/apps.test.ts"] } },
    ],
  },
});
