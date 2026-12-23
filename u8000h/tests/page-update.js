// An update with the real packages. The TV still runs two old helpers when the files are replaced, and then opens the new
// page, which has to get the new helper running without a restart of the TV. Works from 3.7.104 on.
// usage: node u8000h/tests/page-update.js <old package, unpacked> <new package, unpacked>
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { MAIN, SPARE, askHelper, log, newStore, openLauncher, serveApi, sleep, startHelper } = require("./pretend-tv.js");

const [oldPackage, newPackage] = process.argv.slice(2).map((dir) => path.resolve(dir));
const LIMIT_MS = 15_000;
const SETTLE_MS = 4000;
const versionOf = (dir) => fs.readFileSync(path.join(dir, "version.txt"), "utf8").trim();

(async () => {
  const api = serveApi({ power: "on", screen: "launcher" });
  const installed = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tv-app-")), "package");
  const store = newStore();
  const helpers = [];
  const start = (id) => {
    const helper = startHelper(installed, store, id);
    const number = helpers.push(helper);
    log("helper", number, "starts");
    helper.on("exit", (code) => log("helper", number, "ends, code", code));
  };

  fs.cpSync(oldPackage, installed, { recursive: true });
  const hasSpare = fs.existsSync(path.join(oldPackage, "service/spare.js"));
  start(MAIN);
  await sleep(1500);
  start(hasSpare ? SPARE : MAIN);
  await sleep(3500);
  log("the TV runs", (await askHelper()).version);

  fs.rmSync(installed, { recursive: true });
  fs.cpSync(newPackage, installed, { recursive: true });
  const version = versionOf(newPackage);
  log("installed:", version);
  const heard = (what, id) => {
    if (what === "start helper") start(id);
  };
  const { browser } = await openLauncher(installed, heard, /retire/);
  for (let waited = 0; waited < LIMIT_MS; waited += 250) {
    await sleep(250);
    const running = await askHelper();
    if (running && running.version === version && !running.retiring) break;
  }
  await sleep(SETTLE_MS);

  const running = await askHelper();
  const alive = helpers.filter((helper) => helper.exitCode === null).length;
  const ok = !!running && running.version === version && alive === 1 && running.apps.length > 0;
  log(ok ? "OK:" : "WRONG:", "the TV runs", running && running.version, "- helpers alive:", alive);
  await browser.close();
  helpers.forEach((helper) => helper.kill());
  api.close();
  process.exit(ok ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
