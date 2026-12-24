// A pretend TV for the tests that run the real page and the real helper: Samsung's local API, the helper in a process of
// its own, and Chrome in place of the TV's browser. It has only what the launcher asks for.
"use strict";
const { fork } = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const LAUNCHER = "DclHome001.Home";
const MAIN = "DclHome001.Watcher";
const SPARE = "DclHome001.Spare";
const VIEWER = "org.tizen.tv-viewer";
const STORE_ID = /^\d{8,}$/;
const API_PORT = 8001;
const API_REPLY_MS = 60;
const HELPER_PORT = 47790;
const HELPER_INPUTS_MS = 400;
const HELPER_LAUNCH_MS = 200;
const PAGE_INPUTS_MS = 300;
const PAGE_SET_SOURCE_MS = 50;
const SCREEN = { width: 1920, height: 1080 };
const PS5 = { type: "HDMI", number: 1, editName: "PlayStation 5" };
const ANTENNA = { type: "TV", number: 0 };
const APPS = [
  ["org.tizen.netflix-app", "Netflix", "netflix-app"],
  ["111299001912", "YouTube", "Youtube001"],
  ["MCmYXNxgcu.DisneyPlus", "Disney+", "MCmYXNxgcu"],
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const startedAt = Date.now();
const log = (...what) => console.log(((Date.now() - startedAt) / 1000).toFixed(1).padStart(6) + "s", ...what);

/**
 * The TV's local API. `tv` is { power, screen, pageClosed } and can change at any time. The screen shows the launcher or an
 * app from the store, by its ID.
 */
function serveApi(tv) {
  const answer = (url) => {
    const id = decodeURIComponent(url.split("/").pop());
    if (url === "/api/v2/") {
      return { device: { FrameTVSupport: "false", PowerState: tv.power, modelName: "UN55U8000H" } };
    }
    if (id === LAUNCHER) {
      return { running: !tv.pageClosed, visible: tv.power === "on" && tv.screen === "launcher" };
    }
    return STORE_ID.test(id) ? { running: tv.screen === id, visible: tv.screen === id } : null;
  };
  const server = http.createServer((request, response) => {
    // On a real U8000H, this closes the launcher and leaves its helpers alone. Its answer is `true`.
    const closes = request.method === "DELETE" && request.url.endsWith("/" + LAUNCHER);
    tv.pageClosed = tv.pageClosed || closes;
    const body = closes || answer(request.url);
    setTimeout(() => {
      response.writeHead(body ? 200 : 404, { "content-type": "application/json" });
      response.end(JSON.stringify(body || {}));
    }, API_REPLY_MS);
  });
  return server.listen(API_PORT, "127.0.0.1");
}

/**
 * Runs in the helper's own process. Messages say whether the PS5 is on, how long the TV was in standby, and by how much
 * this helper is to feel older.
 */
function runHelper(packageDir, storeDir, id = MAIN) {
  let ps5IsOn = false;
  process.on("message", ({ olderMs, ps5, standbyMs }) => {
    ps5IsOn = ps5 === undefined ? ps5IsOn : ps5;
    if (olderMs) {
      const { hrtime } = process;
      const { uptime } = os;
      process.hrtime = () => [hrtime()[0] + olderMs / 1000, hrtime()[1]];
      os.uptime = () => uptime() + olderMs / 1000;
    }
    if (standbyMs) {
      // In standby, the clock and the uptime go on, and the timers do not.
      const { now } = Date;
      const { uptime } = os;
      Date.now = () => now() + standbyMs;
      os.uptime = () => uptime() + standbyMs / 1000;
    }
  });
  let questions = 0;
  global.tizen = {
    filesystem: {
      resolve(_, done) {
        questions += 1;
        // A helper that the TV runs by itself asks three times as it starts. On a real U8000H, the second question leads
        // to nothing and the third one is answered. The first one may lead to nothing too.
        if (questions > 2) done({ toURI: () => "file://" + storeDir });
      },
    },
    // Only with this, the helper's IP control asks the first question.
    messageport: {
      requestTrustedLocalMessagePort: () => ({ addMessagePortListener: () => 1, removeMessagePortListener() {} }),
    },
    systeminfo: {
      getCapability: (key) => (key.endsWith("platform.version") ? "10.0" : ""),
      getPropertyValue: (_, done) =>
        setTimeout(
          () => done({ connected: ps5IsOn ? [PS5] : [], disconnected: ps5IsOn ? [] : [PS5] }),
          HELPER_INPUTS_MS,
        ),
    },
    ApplicationControl: function () {},
    application: {
      launch(app, done) {
        process.send({ launch: app });
        setTimeout(() => done && done(), HELPER_LAUNCH_MS);
      },
      launchAppControl(_, service, done) {
        process.send({ start: service });
        done();
      },
      getCurrentApplication: () => ({ exit: () => process.exit(0) }),
    },
  };
  require(path.join(packageDir, "service", id === SPARE ? "spare.js" : "index.js")).onStart();
}
const startHelper = (packageDir, storeDir, id = MAIN) => fork(__filename, [packageDir, storeDir, id]);
const newStore = () => fs.mkdtempSync(path.join(os.tmpdir(), "tv-store-"));

/** What the helper says about itself, or null when none is running. */
function askHelper(path = "/", headers = {}) {
  return new Promise((resolve) => {
    http
      .get({ host: "127.0.0.1", port: HELPER_PORT, path, headers }, (response) => {
        let body = "";
        response.on("data", (chunk) => (body += chunk));
        response.on("end", () => resolve(JSON.parse(body)));
      })
      .on("error", () => resolve(null));
  });
}

/** Runs in the page before the launcher: the TV's own objects. The test hears about it through `window.tellTest`. */
function pretendTizen({ antenna, apps, inputsMs, ps5, setSourceMs, viewer }) {
  let source = antenna;
  window.pretend = { hidden: false, ps5: false };
  Object.defineProperty(document, "hidden", { get: () => window.pretend.hidden });
  window.tizen = {
    tvwindow: {
      getSource: () => source,
      setSource({ number, type }, done) {
        source = { number, type };
        window.tellTest("source", type === "TV" ? "antenna" : type + number);
        setTimeout(done, setSourceMs);
      },
      hide() {},
      show() {},
    },
    systeminfo: {
      getCapability: (key) => (key.endsWith("platform.version") ? "10.0" : ""),
      getPropertyValue(property, done, failed) {
        if (property !== "VIDEOSOURCE") {
          failed && failed({ name: "NotSupportedError" });
          return;
        }
        setTimeout(() => {
          const isOn = window.pretend.ps5;
          done({ connected: isOn ? [ps5] : [], disconnected: isOn ? [antenna] : [ps5, antenna] });
        }, inputsMs);
      },
      // This TV never says that something changed, so the page has to look.
      addPropertyValueChangeListener: () => 1,
      removePropertyValueChangeListener() {},
    },
    ApplicationControl: function () {},
    application: {
      getAppsInfo: (done) => done(apps.map(([id, name, packageId]) => ({ id, name, packageId, show: true }))),
      getAppInfo: () => ({ version: "0.0.0" }),
      getAppMetaData: () => [],
      getCurrentApplication: () => ({ getRequestedAppControl: () => null }),
      launch(id, done) {
        window.tellTest(id === viewer ? "viewer" : "launch", id);
        done && done();
      },
      launchAppControl(_, id, done) {
        window.tellTest("start helper", id);
        done && done();
      },
    },
  };
  // The launcher loads the TV's service module in a script tag, which Chrome does not know.
  class Service {
    constructor(id) {
      this.id = id;
    }
    start() {
      window.tellTest("start helper", this.id);
      return Promise.resolve();
    }
  }
  const { appendChild } = Node.prototype;
  Node.prototype.appendChild = function (node) {
    if (node.tagName !== "SCRIPT" || !/wrt:service/.test(node.textContent || "")) {
      return appendChild.call(this, node);
    }
    setTimeout(() => window.dispatchEvent(new CustomEvent("aero-wrt-service", { detail: Service })), 20);
    return node;
  };
}

/** Opens the launcher in Chrome. `heard(what, detail)` is called for everything that it does to the TV. */
async function openLauncher(packageDir, heard, requests = /home|leave|retire|main=/) {
  const { chromium } = require("@playwright/test"); // only here, because every helper loads this file too
  const browser = await chromium.launch({
    executablePath: CHROME,
    args: ["--no-sandbox", "--allow-file-access-from-files", "--disable-web-security"],
  });
  const page = await browser.newPage({ viewport: SCREEN });
  page.on("pageerror", (error) => log("page error:", error.message));
  page.on("request", (request) => {
    const [, said] = request.url().split(":" + HELPER_PORT);
    if (said && requests.test(said)) log("  page →", decodeURIComponent(said).slice(0, 120));
  });
  await page.route(/^https:/, (route) => route.abort());
  await page.exposeFunction("tellTest", heard);
  await page.addInitScript(pretendTizen, {
    antenna: ANTENNA,
    apps: APPS,
    inputsMs: PAGE_INPUTS_MS,
    ps5: PS5,
    setSourceMs: PAGE_SET_SOURCE_MS,
    viewer: VIEWER,
  });
  await page.goto("file://" + path.join(packageDir, "index.html"));
  return { browser, page };
}

module.exports = { LAUNCHER, MAIN, SPARE, askHelper, log, newStore, openLauncher, serveApi, sleep, startHelper };
if (require.main === module) {
  runHelper(...process.argv.slice(2));
}
