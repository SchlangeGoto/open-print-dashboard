import { defineConfig, devices } from "@playwright/test";

const rawPort = process.env.PLAYWRIGHT_PORT || "3210";
const port = Number(rawPort);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error(`Invalid PLAYWRIGHT_PORT: "${rawPort}"`);
}
const baseURL = `http://localhost:${port}`;

const rawWorkers = process.env.PLAYWRIGHT_WORKERS;
const trimmedWorkers = rawWorkers?.trim();
let workers: number | undefined;
if (trimmedWorkers) {
  const parsed = Number(trimmedWorkers);
  if (
    !/^\d+$/.test(trimmedWorkers) ||
    !Number.isSafeInteger(parsed) ||
    parsed < 1
  ) {
    throw new Error(`Invalid PLAYWRIGHT_WORKERS: "${rawWorkers}"`);
  }
  workers = parsed;
} else if (process.env.CI) {
  workers = 2;
}

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers,
  // Next dev compiles routes on first request, which can take a while on a
  // cold cache. Keep CI timeouts tight since CI runs the pre-built app.
  timeout: process.env.CI ? 30_000 : 120_000,
  expect: { timeout: process.env.CI ? 10_000 : 15_000 },
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never" }]]
    : "list",
  use: {
    baseURL,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command: process.env.CI
      ? `npm run start -- -p ${port}`
      : `npm run dev -- -p ${port}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
