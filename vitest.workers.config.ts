// Runs test/workers/*.spec.ts inside workerd (Cloudflare's local runtime) through real Durable Object stubs.
// Separate from vitest.config.ts on purpose: `npm test` stays Node-only and never picks these files up (*.spec.ts vs *.test.ts).
import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
  test: {
    include: ["test/workers/**/*.spec.ts"],
    testTimeout: 20_000,
    poolOptions: {
      workers: {
        // Alarms and hibernating WebSockets do not mix with per-test storage isolation; every test uses its own tenant name instead.
        isolatedStorage: false,
        singleWorker: true,
        wrangler: { configPath: "./wrangler.test.jsonc" },
      },
    },
  },
});
