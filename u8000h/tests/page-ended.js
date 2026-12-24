// The TV ends the helpers behind the launcher, one after the other, and never starts one again by itself. The real page and
// the real helpers have to keep going all the same. Then an app covers the launcher: the helper has to close the page, and
// to open it again when Home is pressed. Last, the TV starts both helpers at the same moment, as after an installation: one
// of them has to end itself, once.
// usage: node u8000h/tests/page-ended.js build/u8000h/package
// It says OK or WRONG for every step, and ends with an error if anything was wrong.
"use strict";
const path = require("path");
const {
  MAIN,
  SPARE,
  askHelper,
  log,
  newStore,
  openLauncher,
  serveApi,
  sleep,
  startHelper,
} = require("./pretend-tv.js");

const PACKAGE = path.resolve(process.argv[2]);
const APP = { id: "111299001912", name: "YouTube" };
const START_MS = 1200; // from asking the TV for a helper to its first line
const OLDER_MS = 200_000; // a helper starts the other one three minutes after its own start
const LIMIT_MS = 30_000;
const SHORT_LOOK_MS = 10_000; // into an app and back, without a new start of the launcher
const SETTLE_MS = 4_000;
const HELLOS_MS = 12_000; // two of the calls with which a helper that waits says that it is there
const NAMES = { [MAIN]: "main", [SPARE]: "spare" };
let wrong = 0;

(async () => {
  const tv = { power: "on", screen: "launcher", pageClosed: false };
  const api = serveApi(tv);
  const store = newStore();
  const running = {};
  const launched = [];
  const opened = []; // by a helper
  let starts = 0;
  const start = async (id) => {
    log("the TV is asked to start the", NAMES[id], "helper");
    if (running[id]) return;
    starts += 1;
    await sleep(START_MS);
    const helper = startHelper(PACKAGE, store, id);
    running[id] = helper;
    helper.on("message", ({ start: other, launch }) => {
      if (other) start(other);
      if (launch) opened.push(launch);
    });
    helper.on("exit", () => (running[id] = null));
  };
  const end = async (id) => {
    log("--- the TV ends the", NAMES[id], "helper");
    running[id].kill("SIGKILL");
    while (running[id]) await sleep(10);
  };
  const expect = async (what, isSo) => {
    const since = Date.now();
    while (!(await isSo()) && Date.now() - since < LIMIT_MS) await sleep(50);
    const ok = await isSo();
    wrong += ok ? 0 : 1;
    log(ok ? "OK" : "WRONG", "after", ((Date.now() - since) / 1000).toFixed(1) + "s:", what);
    return Date.now() - since;
  };
  const both = async () => !!running[MAIN] && !!running[SPARE] && (await askHelper())?.spare === "ready";

  const { browser, page } = await openLauncher(PACKAGE, (what, id) => {
    if (what === "start helper") start(id);
    if (what === "launch") launched.push(id);
  });
  const show = (screen) => {
    tv.screen = screen;
    return page.evaluate((hidden) => {
      window.pretend.hidden = hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    }, screen !== "launcher");
  };
  await expect("the page started one helper", async () => !!(await askHelper()));
  for (const id of [MAIN, SPARE, MAIN]) {
    const other = id === MAIN ? SPARE : MAIN;
    if (!running[other]) {
      running[id].send({ olderMs: OLDER_MS });
      await expect("it started the " + NAMES[other] + " one", both);
    }
    await end(id);
    const before = launched.length;
    page.evaluate((app) => window.AeroTizen.apps.launch(app), APP);
    const took = await expect("an app opens from the launcher all the same", async () => launched.length > before);
    if (took > 2000) {
      wrong += 1;
      log("WRONG: that took too long");
    }
    running[other].send({ olderMs: OLDER_MS });
    await expect("the " + NAMES[other] + " one started the " + NAMES[id] + " one again", both);
  }
  const { records } = await askHelper("/diagnostics/logs", { "x-aerotizen-diagnostics": "1" });
  const logged = records.filter(({ event }) => event === "service.start").length;
  log(logged === 4 ? "OK:" : "WRONG:", "the log goes back to the first helper, with", logged, "starts");
  wrong += logged === 4 ? 0 : 1;
  log(starts === 5 ? "OK:" : "WRONG:", starts, "helpers were started in all");
  wrong += starts === 5 ? 0 : 1;

  const openApp = async () => {
    await page.evaluate((app) => window.AeroTizen.apps.launch(app), APP);
    await show(APP.id);
  };
  await openApp();
  await sleep(SHORT_LOOK_MS);
  await show("launcher");
  await sleep(SETTLE_MS);
  log(tv.pageClosed ? "WRONG:" : "OK:", "a short look into an app leaves the launcher open");
  wrong += tv.pageClosed ? 1 : 0;
  await openApp();
  await expect("behind the app, the helper closes the launcher", async () => tv.pageClosed);
  await browser.close();
  await expect("its helper goes on", async () => (await askHelper())?.watched === APP.id);
  const returns = opened.length;
  tv.screen = "nothing";
  await expect("Home opens the launcher again", async () => opened.length > returns);

  for (const id of [MAIN, SPARE]) if (running[id]) await end(id);
  await Promise.all([MAIN, SPARE].map(start));
  await expect("both helpers have started at the same moment", both);
  const helpers = Object.values(running);
  helpers.forEach((helper) => helper.send({ olderMs: OLDER_MS }));
  await expect("the one that waits ends itself", async () => helpers.some(({ exitCode }) => exitCode === 0));
  await start([MAIN, SPARE].find((id) => !running[id]));
  await expect("the TV has started it again", both);
  await sleep(HELLOS_MS);
  const goesOn = helpers.filter(({ exitCode }) => exitCode === null).length === 1 && (await both());
  log(goesOn ? "OK:" : "WRONG:", "after that, both stay");
  wrong += goesOn ? 0 : 1;
  Object.values(running).forEach((helper) => helper && helper.kill());
  api.close();
  process.exit(wrong ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
