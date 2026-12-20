import { defineConfig } from "vitest/config";
import dotenv from "dotenv";

dotenv.config({ path: ".env.local" });

export default defineConfig({
  test: {

    include: [
      "src/**/*.test.ts",
      "test/e2e-relay.test.ts",
      "test/e2e-acp.test.ts",
    ],
    isolate: false,

    maxWorkers: 2,
  },
});
