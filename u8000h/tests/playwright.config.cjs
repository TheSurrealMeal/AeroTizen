// The project's browser tests with a Chrome that is already installed, for places that cannot download Playwright's own.
// usage: npx playwright test -c u8000h/tests/playwright.config.cjs          after npm run build
"use strict";
const path = require("path");

const REPO = path.join(__dirname, "../..");
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const TEST_LIMIT_MS = 60_000;
const SERVER_LIMIT_MS = 90_000;
const base = require(path.join(REPO, "playwright.config.cjs"));

module.exports = {
  ...base,
  testDir: path.join(REPO, "tests/browser"),
  outputDir: path.join(REPO, "build/u8000h/browser-tests"),
  timeout: TEST_LIMIT_MS,
  reporter: [["list"]],
  webServer: base.webServer.map((server) => ({ ...server, cwd: REPO, timeout: SERVER_LIMIT_MS })),
  use: { ...base.use, launchOptions: { executablePath: CHROME, args: ["--no-sandbox"] } },
};
