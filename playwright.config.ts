import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
  use: {
    baseURL: "http://localhost:3100",
    trace: "on-first-retry",
    // The STOP button pulses forever when ready; with motion reduced (as the
    // CSS already supports) Playwright can see it standing still and click.
    contextOptions: { reducedMotion: "reduce" },
  },
  webServer: {
    command:
      "npm run build && JOGASTOP_DATABASE_PATH=/tmp/jogastop-playwright.db npm run start -- -p 3100",
    reuseExistingServer: !process.env.CI,
    url: "http://localhost:3100",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
});
