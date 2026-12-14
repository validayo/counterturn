import { defineConfig } from "@playwright/test";
const host = "127.0.0.1",
  port = 4174,
  baseURL = "http://" + host + ":" + port;
export default defineConfig({
  testDir: "tests",
  testMatch: "**/*.spec.ts",
  workers: 1,
  use: { baseURL, viewport: { width: 1440, height: 900 } },
  webServer: {
    command: "python ../lab/workbench.py --port " + port,
    url: baseURL,
    stderr: "ignore",
  },
});
