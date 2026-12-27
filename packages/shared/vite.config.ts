import "vite-plus/test/config";
import { defineConfig } from "vite-plus";

// Tests borrow the root vite.config.ts for `vp run test`; keep direct `vp test run` aligned.
export default defineConfig({
  run: {
    tasks: {
      test: {
        command: "vp test run --config ../../vite.config.ts --dir .",
        cache: {
          // Vitest reads and rewrites these caches while running otherwise unchanged tests.
          input: [{ auto: true }, "!**/node_modules/.vite/**", "!**/node_modules/.vitest-cache/**"],
          output: [],
          untrackedEnv: ["GITHUB_ACTIONS", "GITHUB_STEP_SUMMARY"],
        },
      },
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: [
      "./src/testing/i18n.ts",
      "./src/testing/longTempDir.ts",
      "./src/testing/providerEnv.ts",
      "./src/testing/gitEnv.ts",
    ],
  },
});
