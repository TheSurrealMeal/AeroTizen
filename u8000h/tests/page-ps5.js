// The real page and the real helper on a TV that wakes up for the PS5, but stays on the input that it had.
// usage: node u8000h/tests/page-ps5.js build/u8000h/package [--late]
//   --late: the TV lists the PS5 as on only 3 to 6 seconds after waking up
// It says OK or WRONG for every step, and ends with an error if anything was wrong.
"use strict";
const path = require("path");
const { LAUNCHER, log, newStore, openLauncher, serveApi, sleep, startHelper } = require("./pretend-tv.js");

const PACKAGE = path.resolve(process.argv[2]);
const LATE = process.argv.includes("--late");
const LATE_MS = [3000, 4500, 6000];
const STANDBY_MS = 3_600_000;
const START_MS = 9000; // the launcher's own start
const OPEN_MS = 500; // from asking the TV for something to seeing it
const LIMIT_MS = 20_000;
const STAY_MS = 2500;

const tv = { power: "on", ps5: false, screen: "launcher", source: "antenna" };
const onSource = () => (tv.source === "antenna" ? "antenna" : tv.ps5 ? "PS5" : "no signal");
let wrong = 0;

(async () => {
  const api = serveApi(tv);
  const helper = startHelper(PACKAGE, newStore());
  const setHidden = (hidden) =>
    launcher.page.evaluate((value) => {
      window.pretend.hidden = value;
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  const show = async (screen, why) => {
    tv.screen = screen;
    log("on screen:", screen, "-", why);
    await setHidden(screen !== "launcher");
  };
  helper.on("message", async ({ launch }) => {
    if (launch !== LAUNCHER) return;
    await sleep(OPEN_MS);
    if (tv.power === "on") await show("launcher", "opened by the helper");
  });
  const launcher = await openLauncher(PACKAGE, async (what, detail) => {
    if (what === "source") tv.source = detail;
    if (what === "viewer") {
      await sleep(OPEN_MS);
      await show(onSource(), "opened by the page");
    }
  });
  await sleep(START_MS);

  const setPs5 = async (isOn) => {
    tv.ps5 = isOn;
    helper.send({ ps5: isOn });
    await launcher.page.evaluate((value) => (window.pretend.ps5 = value), isOn);
    log("the TV lists the PS5 as", isOn ? "on" : "off");
  };
  const wake = async (why) => {
    log("--- TV off, then", why);
    tv.power = "standby";
    await setHidden(true);
    await sleep(1500);
    helper.send({ standbyMs: STANDBY_MS });
    await sleep(300);
    tv.screen = onSource();
    tv.power = "on";
    log("on screen:", tv.screen, "- the TV's own choice");
  };
  const expect = async (screen) => {
    const since = Date.now();
    while (tv.screen !== screen && Date.now() - since < LIMIT_MS) await sleep(50);
    const took = ((Date.now() - since) / 1000).toFixed(1) + "s";
    const came = tv.screen === screen;
    await sleep(STAY_MS);
    const ok = came && tv.screen === screen;
    wrong += ok ? 0 : 1;
    log(ok ? "OK" : "WRONG", "after", took + ":", tv.screen);
  };
  const switchPs5Off = async () => {
    log("--- PS5 switched off");
    await setPs5(false);
    await expect("launcher");
  };

  if (LATE) {
    for (const lateMs of LATE_MS) {
      await wake("the PS5 wakes it and is listed " + lateMs / 1000 + " seconds later");
      await sleep(lateMs);
      await setPs5(true);
      await expect("PS5");
      await switchPs5Off();
    }
  } else {
    for (const last of ["antenna", "PS5"]) {
      const waking = wake("the PS5 wakes it, last input: " + last);
      await setPs5(true);
      await waking;
      await expect("PS5");
      await switchPs5Off();
    }
    await wake("the power button, with the PS5 off");
    await expect("launcher");
    log("--- PS5 switched on while the launcher is on screen, and the TV does nothing");
    await setPs5(true);
    await expect("PS5");
  }
  await launcher.browser.close();
  helper.kill();
  api.close();
  process.exit(wrong ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
