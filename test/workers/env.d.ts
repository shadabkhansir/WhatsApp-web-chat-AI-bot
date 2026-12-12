/// <reference types="@cloudflare/vitest-pool-workers" />
import type { TestEnv } from "./entry";

declare module "cloudflare:test" {
  interface ProvidedEnv extends TestEnv {}
}
