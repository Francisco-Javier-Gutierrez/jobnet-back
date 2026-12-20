import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    setupFiles: ["./tests/setup.ts"],
    exclude: ["node_modules/**", "dist/**", "coverage/**"],
    coverage: {
      provider: "v8",
      exclude: [
        "src/**/*.test.ts",
        "src/**/*.d.ts",
        "src/lambda.ts",
        "src/server.ts",
        "src/infrastructure/lambda/**",
      ],
      thresholds: {
        lines: 70,
        functions: 70,
        branches: 60,
        statements: 70,
      },
    },
  },
});
