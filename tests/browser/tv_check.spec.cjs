const { test, expect } = require("./launcher_fixture.cjs");
const { closeSettings, openCategory } = require("./drawer_helpers.cjs");

const NETFLIX = "3201907018807";
const line = (index) => ({
  at: 1766450000000 + index * 1000,
  kind: index % 9 ? "tv" : "launch",
  detail: NETFLIX + " is on screen",
});
const reply = {
  schema_version: 1,
  answers: { answered: 812, average_ms: 41, missing: 3, slowest_ms: 930 },
  checking_s: 725,
  history: Array.from({ length: 60 }, (_, index) => line(index)),
  inputs: [
    { key: "HDMI:1", name: "PlayStation 5", console: true, on: true },
    { key: "HDMI:2", name: "Cable box", console: false, on: false },
    { key: "HDMI:3", name: "", console: false, on: false },
  ],
  inputs_readable: false,
  mode: "watcher",
  platform: 10,
  samsung_home: [
    { id: "com.samsung.tv.csfs", state: "always visible" },
    { id: "com.samsung.tv.home.mainhub", state: "unknown" },
  ],
  uptime_s: 8040,
};

async function setup(page, answer) {
  const requests = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("https://**/*", (route) => route.fulfill({ body: "{}" }));
  await page.addInitScript(() => {
    window.tizen = {
      systeminfo: { getCapability: () => "10.0" },
      ApplicationControl: function () {},
      application: {
        getAppsInfo: (done) => done([{ id: "org.tizen.netflix-app", name: "Netflix", packageId: "Netflix001" }]),
        launch() {},
        launchAppControl() {},
      },
    };
  });
  await page.route("http://127.0.0.1:47790/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    const body =
      path === "/check"
        ? answer
        : { homeControl: { protocol: 1, app_id: "DclHome001.Home", mode: "watcher" }, heartbeats: 1 };
    await route.fulfill({
      contentType: "application/json",
      headers: { "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify(body),
    });
  });
  await page.goto("/");
  await page.waitForFunction(() => AeroTizen.apps.getSnapshot().ready);
  await page.locator("#gear").click();
  return { errors, requests };
}

test("the TV check fits on one screen and can be asked again with the remote", async ({ page }) => {
  const { errors, requests } = await setup(page, reply);
  const checks = () => requests.filter((path) => path === "/check").length;
  expect(checks()).toBe(0);
  await openCategory(page, "check");
  const facts = page.locator('[data-tv-check="facts"]');
  const lines = page.locator('[data-tv-check="lines"] > li');
  await expect(facts).toContainText("812 answers, 41 ms on average, slowest 930 ms, 3 missing");
  await expect(facts).toContainText("HDMI 1 PlayStation 5: on, HDMI 2 Cable box: off, HDMI 3: off");
  await expect(facts).toContainText("the helper cannot read the inputs itself");
  await expect(lines).toHaveCount(26);
  await expect(lines.last()).toContainText("Netflix is on screen");
  const overflow = await page.evaluate(() =>
    ["scroll", "menu"].map((name) => {
      const area = document.querySelector(`[data-settings-drawer="${name}"]`);
      return area.scrollHeight - area.clientHeight;
    }),
  );
  expect(overflow).toEqual([0, 0]);
  expect(checks()).toBe(1);
  await expect(page.locator('[data-key="check:refresh"]')).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(checks).toBe(2);
  await closeSettings(page);
  await page.locator("#gear").click();
  expect(checks()).toBe(2);
  expect(errors).toEqual([]);
});

test("the TV check says when the helper gives no usable answer", async ({ page }) => {
  const { errors } = await setup(page, { error: "nothing" });
  await openCategory(page, "check");
  await expect(page.getByText("The background helper isn’t running.")).toBeVisible();
  await expect(page.locator('[data-tv-check="facts"]')).toHaveCount(0);
  expect(errors).toEqual([]);
});
