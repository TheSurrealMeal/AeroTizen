"use strict";
// Watcher integration tests. All clocks, Art replies and HTTP requests are local mocks.
const assert = require("node:assert/strict");
const vm = require("node:vm");
const url = require("node:url");
const { EventEmitter } = require("node:events");
const { loadTypeScript } = require("./helpers/load_typescript.cjs");
const { serviceFactory, serviceSource } = require("./helpers/load_service.cjs");
const { createDiagnostics } = loadTypeScript("launcher/src/diagnostics/createDiagnostics.ts");
const { createDiagnosticsPrivacy } = loadTypeScript("launcher/src/diagnostics/createDiagnosticsPrivacy.ts");
const { createDiagnosticsContext } = loadTypeScript("launcher/src/diagnostics/service/createDiagnosticsContext.ts");
const createHomeMode = serviceFactory("home-mode", "launcher/src/service/createHomeMode.ts");
const serviceModules = Object.fromEntries(
  [
    "createCompanion",
    "createHomeSignal",
    "createInputMonitor",
    "createLauncherView",
    "createLifeSign",
    "createPageCloser",
    "createPrivateFolder",
    "createTvLog",
    "createUpdateCheck",
    "createWatcherSession",
  ].map((name) => ["./" + name, loadTypeScript("launcher/src/service/" + name + ".ts")]),
);
for (const name of ["homeWatcher", "tvCheck"]) {
  serviceModules["../contracts/" + name] = loadTypeScript("launcher/src/contracts/" + name + ".ts");
}
const source = serviceSource("index", "launcher/src/service/index.ts");
const SELF = "DclHome001.Home";
const PS5 = "PlayStation 5";
const NETFLIX = "3201907018807";
const YOUTUBE = "111299001912";
const { WATCHER_PORT } = loadTypeScript("launcher/src/service/protocol.ts");

function harness(options = {}) {
  let clock = 1000000;
  let serial = 0;
  const timers = new Map();
  const requests = [];
  const hellos = [];
  const services = [];
  const servers = [];
  const launches = [];
  const artReplies = [];
  const held = new Set();
  const statuses = new Map([[SELF, { running: true, visible: false }]]);
  let capability = options.capability === undefined ? true : options.capability;
  let powerState = "on";
  let inputs = options.inputs;
  let artOptions;
  let artValue = "unknown";
  const stored = options.stored || new Map();
  let heldStorage;
  let answerMs = 0;
  let inputRead = { ms: 0, blocks: false };
  let installed = options.version;
  const exits = [];
  const inFolder = (tz, open, failed) =>
    tz?.filesystem ? tz.filesystem.resolve("wgt-private", open, failed, "rw") : open();
  const preference = options.noPreference
    ? null
    : {
        exists: (key) => stored.has(key),
        getValue: (key) => stored.get(key),
        setValue(key, value) {
          if (options.failStorage) throw new Error("storage failed");
          stored.set(key, value);
        },
      };
  const art = {
    starts: 0,
    stops: 0,
    start() {
      this.starts += 1;
    },
    stop() {
      this.stops += 1;
      artValue = "unknown";
      artOptions.onChange("unknown", "stopped");
    },
    fresh(callback) {
      artReplies.push({ at: clock, callback });
    },
    getState() {
      return { artMode: artValue };
    },
  };
  function timer(fn, delay, interval) {
    const id = ++serial;
    timers.set(id, { at: clock + delay, fn, interval });
    return id;
  }
  function advance(ms) {
    const end = clock + ms;
    let steps = 0;
    for (;;) {
      let selected;
      for (const [id, entry] of timers) {
        if (entry.at <= end && (!selected || entry.at < selected.entry.at)) selected = { id, entry };
      }
      if (!selected) break;
      assert.ok(++steps < 100000, "timer loop must settle");
      clock = Math.max(clock, selected.entry.at); // later, when something held up the process
      if (selected.entry.interval) selected.entry.at = clock + selected.entry.interval;
      else timers.delete(selected.id);
      selected.entry.fn();
    }
    clock = Math.max(clock, end);
  }
  // Shows one app, or Samsung Home or an external input when there is no ID.
  function show(id) {
    for (const [key, value] of statuses) {
      if (value.visible) statuses.set(key, { running: true, visible: false });
    }
    if (id) statuses.set(id, { running: true, visible: true });
  }
  function responseFor(path) {
    if (path === "/api/v2/") {
      if (capability === "http-error") return { status: 503, body: {} };
      if (capability === "malformed") return { status: 200, body: { device: {} } };
      if (capability === "bad-metadata") return { status: 200, body: { device: { PowerState: "invalid" } } };
      if (capability === "legacy") return { status: 200, body: { device: { modelName: "Legacy Samsung TV" } } };
      return {
        status: 200,
        body: {
          device:
            capability === "missing"
              ? { PowerState: powerState }
              : { FrameTVSupport: capability, PowerState: powerState },
        },
      };
    }
    const id = decodeURIComponent(path.slice("/api/v2/applications/".length));
    if (statuses.get(id) === "error") return { status: 500, body: {} };
    return statuses.has(id) ? { status: 200, body: statuses.get(id) } : { status: 404, body: {} };
  }
  function respond(item, response = responseFor(item.options.path)) {
    const res = new EventEmitter();
    res.statusCode = response.status;
    item.callback(res);
    res.emit("data", typeof response.body === "string" ? response.body : JSON.stringify(response.body));
    res.emit("end");
    item.replied = true;
  }
  const closings = [];
  const http = {
    // The TV closes an app.
    request({ method, path }, callback) {
      assert.equal(method, "DELETE");
      closings.push({ at: clock, path });
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.end = () =>
        timer(
          () => {
            const id = decodeURIComponent(path.slice("/api/v2/applications/".length));
            if (!(typeof options.keepsOpen === "function" ? options.keepsOpen() : options.keepsOpen))
              statuses.set(id, { running: false, visible: false });
            callback(Object.assign(new EventEmitter(), { statusCode: 200, resume() {} }));
          },
          answerMs,
          0,
        );
      return req;
    },
    get(options, callback) {
      const req = new EventEmitter();
      if (options.port === WATCHER_PORT) {
        const answer = (body) => respond({ options, callback }, { status: 200, body });
        hellos.push({ at: clock, path: options.path, answer });
        return req;
      }
      const item = { options, callback, req, replied: false };
      req.destroy = () => {
        item.destroyed = true;
      };
      requests.push(item);
      if (!held.has(options.path)) timer(() => respond(item), answerMs, 0);
      return req;
    },
    createServer(handler) {
      const server = new EventEmitter();
      server.handler = handler;
      server.listen = (port, host) => {
        server.port = port;
        server.host = host;
        const inUse = typeof options.portInUse === "function" ? options.portInUse() : options.portInUse;
        if (inUse) server.emit("error", Object.assign(new Error("in use"), { code: "EADDRINUSE" }));
        else server.emit("listening");
      };
      server.close = () => {
        server.closed = true;
      };
      servers.push(server);
      return server;
    },
  };
  const context = {
    module: { exports: {} },
    Symbol: undefined,
    Map: undefined,
    Set: undefined,
    Promise: undefined,
    performance: undefined,
    require(name) {
      if (name === "./protocol") return loadTypeScript("launcher/src/service/protocol.ts");
      if (name === "http") return http;
      if (name === "./diagnostics")
        return {
          createDiagnostics: (kind) => createDiagnostics(kind, { later: (fn, ms) => timer(fn, ms, 0) }),
        };
      if (name === "./diagnostics-context")
        return () =>
          createDiagnosticsContext({
            privacy: createDiagnosticsPrivacy(),
            arch: process.arch,
            read: (done) => done(null, "VERSION_ID=9.0.0\nBUILD_ID=test"),
          });
      if (name === "./diagnostics-store")
        return (tz, ready) =>
          inFolder(
            tz,
            () => ready(options.diagnosticsStorage || null),
            () => ready(null),
          );
      if (name === "./ip-control") {
        if (options.ipControlLoadError) throw options.ipControlLoadError;
        return (host) => options.ipControl?.(host);
      }
      if (name === "./artmode")
        return (config) => {
          artOptions = config;
          return art;
        };
      if (name === "./home-mode") return createHomeMode;
      if (name === "./home-store")
        return (tz, ready) => {
          heldStorage = () => ready(preference, !!options.storageReadFailed);
          if (!options.holdStorage) inFolder(tz, heldStorage, () => ready(null, true));
        };
      if (name === "url") return url;
      if (serviceModules[name]) return serviceModules[name];
      if (name === "../js/build-info" && options.version) return { version: options.version };
      if (name === "fs" && options.version)
        return { readFileSync: (path) => (/build-info\.js$/.test(path) ? `{"version":"${installed}"}` : "") };
      if (name === "os" && options.bootedAt !== undefined) return { uptime: () => (clock - options.bootedAt) / 1000 };
      throw new Error("Unexpected require: " + name);
    },
    __dirname: "/app/service",
    ...(options.version ? { process: { exit: (code) => exits.push({ at: clock, code }) } } : {}),
    Date: { now: () => clock },
    setTimeout: (fn, ms) => timer(fn, ms, 0),
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => timer(fn, ms, ms),
    clearInterval: (id) => timers.delete(id),
    tizen: {
      preference,
      ...(options.resolveFolder ? { filesystem: { resolve: options.resolveFolder } } : {}),
      systeminfo: {
        getCapability: () => options.platform || "9.0",
        getPropertyValue(property, success, failure) {
          assert.equal(property, "VIDEOSOURCE");
          if (!inputs) return failure();
          const port = ([number, { name, on }]) => ({ type: "HDMI", number: Number(number), editName: name, on });
          const answer = () => {
            const all = Object.entries(inputs).map(port);
            success({ connected: all.filter(({ on }) => on), disconnected: all.filter(({ on }) => !on) });
          };
          if (inputRead.blocks) clock += inputRead.ms; // nothing else in the process runs meanwhile
          if (inputRead.ms) timer(answer, inputRead.blocks ? 0 : inputRead.ms, 0);
          else answer();
          return undefined;
        },
      },
      ApplicationControl: function (operation) {
        this.operation = operation;
      },
      application: {
        launchAppControl({ operation }, id, success, failure) {
          services.push({ at: clock, id, operation });
          if (options.serviceError) failure(options.serviceError);
          else success();
        },
        launch(id, success, failure) {
          launches.push({ at: clock, id });
          if (options.launchError) {
            failure(options.launchError);
            return;
          }
          if (options.pageStart && id === SELF && !statuses.get(SELF).running) {
            const { acceptedMs = 0, shownMs } = options.pageStart; // the TV closed the page before
            const start = () => {
              statuses.set(SELF, { running: true, visible: false });
              success();
            };
            const appear = () => {
              if (!statuses.get(SELF).running) return;
              show(SELF);
              control("/home");
            };
            timer(start, acceptedMs, 0);
            timer(appear, shownMs, 0);
            return;
          }
          if (options.launchMs) {
            timer(
              () => {
                if (id === SELF) show(SELF);
                else show(options.storeIds?.[id]);
                if (options.launchReplies) {
                  control("/home"); // the launcher's page says so as soon as it is on screen
                  success?.();
                }
              },
              options.launchMs,
              0,
            );
            if (options.launchReplies) return;
          } else if (!options.misreportsLauncher) statuses.set(SELF, { running: true, visible: true });
          if (success) success();
        },
      },
    },
  };
  context.exports = context.module.exports;
  vm.runInNewContext(source, context, { filename: "watcher.js" });
  function control(path = "/", headers) {
    let body;
    servers[0].handler(
      { method: "GET", url: path, headers },
      {
        writeHead() {},
        end(value) {
          body = JSON.parse(value);
        },
      },
    );
    return body;
  }
  function post(body, overrides = {}) {
    const req = new EventEmitter();
    Object.assign(
      req,
      {
        method: "POST",
        url: "/control/home",
        headers: { "content-type": "application/json", "x-aerotizen-home": "1" },
      },
      overrides,
    );
    let code, value;
    servers[0].handler(req, {
      writeHead(status) {
        code = status;
      },
      end(data) {
        value = JSON.parse(data);
      },
    });
    req.emit("data", typeof body === "string" ? body : JSON.stringify(body));
    req.emit("end");
    return { code, value };
  }
  function handoff(mode, token = "a".repeat(32)) {
    const current = control().homeControl;
    return post({
      expected_mode: current.mode,
      expected_transaction: current.transaction,
      expected_baseline_sha256: current.baseline_sha256,
      mode,
      transaction: mode === "watcher" ? null : token,
      baseline_sha256: mode === "watcher" ? null : "b".repeat(64),
    });
  }
  return {
    api: context.module.exports,
    exits,
    install(version) {
      installed = version;
    },
    art,
    artReplies,
    requests,
    hellos,
    services,
    servers,
    closings,
    launches,
    statuses,
    advance,
    control,
    post,
    handoff,
    stored,
    state: () => control(),
    setArt(value) {
      artValue = value;
      artOptions.onChange(value, "mock reply");
    },
    answerArt(value) {
      assert.ok(artReplies.length, "a fresh Art query must exist");
      const waiter = artReplies.shift();
      artValue = value;
      artOptions.onChange(value, "matching-reply");
      waiter.callback(value);
    },
    hold(id) {
      held.add("/api/v2/applications/" + encodeURIComponent(id));
    },
    holdPath: (path) => held.add(path),
    releasePath: (path) => held.delete(path),
    release(id) {
      held.delete("/api/v2/applications/" + encodeURIComponent(id));
    },
    releaseStorage() {
      heldStorage();
    },
    pendingRequest(id) {
      const path = "/api/v2/applications/" + encodeURIComponent(id);
      return requests.find((item) => item.options.path === path && !item.replied);
    },
    respond,
    setCapability(value) {
      capability = value;
    },
    setInput(number, name, on) {
      inputs = { ...inputs, [number]: { name, on } };
    },
    show,
    // The TV stops timers in standby, while the clock goes on. After a power cut it corrects the clock.
    suspend(ms, corrected = false) {
      clock += ms;
      if (corrected) options.bootedAt += ms;
      for (const entry of timers.values()) entry.at += ms;
    },
    setPowerState(value) {
      powerState = value;
    },
    setAnswerTime(ms) {
      answerMs = ms;
    },
    // How long the TV takes to list its inputs, and whether that holds up the whole process.
    setInputTime(ms, blocks = false) {
      inputRead = { ms, blocks };
    },
    now: () => clock,
  };
}

function ready(options) {
  const h = harness(options);
  h.api.onStart();
  h.advance(0);
  h.setArt("off");
  return h;
}
function candidate(h) {
  h.advance(4500);
  assert.equal(h.artReplies.length, 1, "stable hidden Home requests a fresh Art read");
  assert.equal(h.launches.length, 0);
}
function passFirst(h) {
  h.answerArt("off");
  h.advance(0);
  assert.equal(h.artReplies.length, 1, "app recheck requires another fresh Art read");
}
const tests = [];
function test(name, fn) {
  tests.push([name, fn]);
}

test("Home reclaim requires hidden debounce, two fresh off replies and app rechecks", () => {
  const h = ready();
  h.advance(4499);
  assert.equal(h.artReplies.length, 0);
  h.advance(1);
  assert.equal(h.launches.length, 0);
  passFirst(h);
  h.answerArt("off");
  h.advance(0);
  assert.equal(h.launches.length, 1);
  assert.equal(h.launches[0].id, SELF);
  assert.equal(h.state().guard.launchCalls, 1);
});

test("Art on and unknown prevent startup and normal reclaim", () => {
  for (const value of ["on", "unknown"]) {
    const h = ready();
    h.setArt(value);
    h.advance(12000);
    assert.equal(h.launches.length, 0);
    assert.equal(h.artReplies.length, 0);
    assert.ok(h.state().heartbeats > 30);
  }
});

test("cached off without a matching fresh reply never launches", () => {
  const h = ready();
  candidate(h);
  h.advance(15000);
  assert.equal(h.launches.length, 0);
  assert.ok(h.state().guard.history.some((item) => item.detail === "guard deadline"));
});

test("Art on invalidates either fresh check, including a later stale off callback", () => {
  for (const finalStage of [false, true]) {
    const h = ready();
    candidate(h);
    if (finalStage) passFirst(h);
    h.setArt("on");
    h.answerArt("off");
    h.advance(1000);
    assert.equal(h.launches.length, 0);
    assert.equal(h.state().guard.pending, null);
  }
});

test("leave, watch, home and app inventory changes cancel a pending relaunch", () => {
  for (const path of ["/leave", "/watch?id=AppB", "/home", "/apps?ids=AppB"]) {
    const h = ready();
    candidate(h);
    passFirst(h);
    h.control(path);
    h.answerArt("off");
    assert.equal(h.launches.length, 0, path);
    assert.equal(h.state().guard.pending, null, path);
    if (path === "/leave") {
      h.advance(15000);
      assert.equal(h.launches.length, 0);
      assert.equal(h.state().leaving, true);
    }
  }
});

test("final recheck stands aside when an app becomes visible or newly running", () => {
  for (const visible of [true, false]) {
    const h = ready();
    h.statuses.set("AppB", { running: false, visible: false });
    h.control("/apps?ids=AppB");
    candidate(h);
    h.statuses.set("AppB", { running: true, visible });
    h.answerArt("off");
    h.advance(0);
    assert.equal(h.launches.length, 0);
    assert.equal(h.artReplies.length, 0);
    assert.equal(h.state().watched, "AppB");
  }
});

test("Art change while SELF recheck is outstanding invalidates the late response", () => {
  const h = ready();
  candidate(h);
  h.hold(SELF);
  h.answerArt("off");
  const req = h.pendingRequest(SELF);
  assert.ok(req);
  h.setArt("on");
  h.respond(req);
  h.advance(0);
  assert.equal(h.launches.length, 0);
  assert.equal(h.artReplies.length, 0);
});

test("Art exit restarts the grace period before Home can be reclaimed", () => {
  const h = ready();
  h.setArt("on");
  h.advance(12000);
  h.setArt("off");
  h.advance(2499);
  assert.equal(h.launches.length, 0);
  assert.equal(h.artReplies.length, 0);
  h.advance(201);
  assert.equal(h.artReplies.length, 1);
  passFirst(h);
  h.answerArt("off");
  h.advance(0);
  assert.equal(h.launches.length, 1);
});

test("malformed or unavailable capability blocks instead of assuming Art is unsupported", () => {
  for (const capability of ["malformed", "bad-metadata", "http-error", null, "yes"]) {
    const h = harness({ capability });
    h.api.onStart();
    h.advance(12000);
    assert.equal(h.launches.length, 0);
    assert.equal(h.art.starts, 0);
    assert.equal(h.state().guard.capability, "unknown");
  }
});

test("non-Frame and valid older APIs skip Art checks without starting its client", () => {
  for (const capability of [false, "false", "missing", "legacy"]) {
    const h = harness({ capability });
    h.api.onStart();
    h.advance(5000);
    assert.equal(h.launches.length, 1);
    assert.equal(h.art.starts, 0);
    assert.equal(h.artReplies.length, 0);
    assert.equal(
      h.state().guard.capability,
      capability === false || capability === "false" ? "non-frame" : "not-advertised",
    );
  }
});

test("both supported Frame flag formats require the Art client and block until a fresh status", () => {
  for (const capability of [true, "true"]) {
    const h = harness({ capability });
    h.api.onStart();
    h.advance(12000);
    assert.equal(h.state().guard.capability, "frame");
    assert.equal(h.art.starts, 1);
    assert.equal(h.launches.length, 0);
  }
});

test("failed app checks and late responses cannot authorize a relaunch", () => {
  const h = ready();
  candidate(h);
  h.hold(SELF);
  h.answerArt("off");
  const req = h.pendingRequest(SELF);
  h.advance(1600);
  assert.equal(h.launches.length, 0);
  h.respond(req);
  h.advance(0);
  assert.equal(h.launches.length, 0);
  assert.equal(h.artReplies.length, 0);
});

test("watch change cancels a scan and an unavailable HbbTV host is not reclaimed", () => {
  const h = ready();
  h.statuses.set("AppA", { running: true, visible: true });
  h.control("/watch?id=AppA");
  h.advance(4500);
  assert.equal(h.state().seen, true);
  h.statuses.set("AppA", { running: true, visible: false });
  h.hold("AppA");
  h.advance(300);
  const req = h.pendingRequest("AppA");
  assert.ok(req);
  h.control("/watch?id=org.tizen.hbbtv");
  h.respond(req);
  h.advance(12000);
  assert.equal(h.launches.length, 0);
  assert.equal(h.state().watched, "org.tizen.hbbtv");
  assert.equal(h.artReplies.length, 0);
});

test("watched app disappearance needs debounce and the same double Art guard", () => {
  const h = ready();
  h.statuses.set("AppA", { running: true, visible: true });
  h.control("/apps?ids=AppA");
  h.control("/watch?id=AppA");
  h.advance(4500);
  assert.equal(h.state().seen, true);
  h.statuses.set("AppA", { running: true, visible: false });
  h.advance(1799);
  assert.equal(h.artReplies.length, 0);
  h.advance(1);
  assert.equal(h.artReplies.length, 1);
  passFirst(h);
  h.answerArt("off");
  h.advance(0);
  assert.equal(h.launches.length, 1);
});

test("lifecycle starts once and exit cancels pending authorization", () => {
  const h = ready();
  h.api.onStart();
  assert.equal(h.servers.length, 1);
  assert.equal(h.art.starts, 1);
  candidate(h);
  passFirst(h);
  h.api.onExit();
  h.answerArt("off");
  h.advance(12000);
  assert.equal(h.launches.length, 0);
  assert.equal(h.art.stops, 1);
  assert.equal(h.servers[0].closed, true);
});

test("a buffered Art-on veto after the final off reply prevents commit", () => {
  const h = ready();
  candidate(h);
  passFirst(h);
  h.answerArt("off");
  assert.equal(h.launches.length, 0);
  h.setArt("on");
  h.advance(0);
  assert.equal(h.launches.length, 0);
});

test("missing or standby power status denies a relaunch despite fresh Art off", () => {
  for (const value of [undefined, "standby", "off", "ON"]) {
    const h = ready();
    candidate(h);
    h.setPowerState(value);
    h.answerArt("off");
    h.advance(0);
    assert.equal(h.launches.length, 0);
    assert.equal(h.artReplies.length, 0);
    assert.equal(h.state().guard.lastBlocked, "TV power state unavailable or not on");
  }
});

test("Art round trip preserves a known app with unavailable visibility", () => {
  const h = ready();
  h.statuses.set("Cobalt", { running: true, visible: false });
  h.control("/apps?ids=Cobalt");
  h.control("/watch?id=Cobalt");
  h.advance(5000);
  h.setArt("on");
  h.advance(10000);
  h.setArt("off");
  h.advance(10000);
  assert.equal(h.state().watched, "Cobalt");
  assert.equal(h.launches.length, 0);
  assert.equal(h.artReplies.length, 0);
});

test("non-Frame TVs open the launcher at boot and reclaim Home on the fast path", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(2999);
  assert.equal(h.launches.length, 0, "waits for the boot delay");
  h.advance(1);
  assert.equal(h.launches.length, 1);
  assert.ok(h.state().guard.history.some((item) => item.kind === "launch" && item.detail === "boot"));
  h.advance(5000);
  h.statuses.set(SELF, { running: true, visible: false });
  h.advance(900);
  assert.equal(h.launches.length, 2, "hidden launcher comes back within a second");
  assert.equal(h.artReplies.length, 0);
});

test("non-Frame TVs return from a watched app without the Frame debounce", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(8000);
  h.statuses.set("AppA", { running: true, visible: true });
  h.statuses.set(SELF, { running: true, visible: false });
  h.control("/apps?ids=AppA");
  h.control("/watch?id=AppA");
  h.advance(600);
  assert.equal(h.state().seen, true);
  h.statuses.set("AppA", { running: true, visible: false });
  h.advance(1800);
  assert.equal(h.launches.length, 2);
});

test("apps already running when the inventory arrives are not mistaken for a new app", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(3000);
  assert.equal(h.launches.length, 1);
  h.advance(600); // first snapshot runs before the launcher reports its apps
  h.statuses.set("AppB", { running: true, visible: false });
  h.control("/apps?ids=AppB");
  h.advance(2000);
  h.statuses.set(SELF, { running: true, visible: false });
  h.advance(900);
  assert.equal(h.launches.length, 2);
  assert.equal(h.state().watched, null);
});

test("a failed app status does not hold up Home on non-Frame TVs", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(3000);
  h.statuses.set("AppB", { running: false, visible: false });
  h.control("/apps?ids=AppB");
  h.advance(3000);
  h.statuses.set("AppB", "error");
  h.statuses.set(SELF, { running: true, visible: false });
  h.advance(900);
  assert.equal(h.launches.length, 2);
});

test("an unresolved TV type still opens the launcher after the boot fallback", () => {
  const h = harness({ capability: "http-error" });
  h.api.onStart();
  h.advance(14999);
  assert.equal(h.launches.length, 0);
  h.advance(1);
  assert.equal(h.launches.length, 1);
  assert.equal(h.state().guard.capability, "unknown");
  h.advance(20000);
  assert.equal(h.launches.length, 1, "no reclaim while the type is unknown");
});

function openedBeforeDetection(capability = "http-error", options = {}) {
  const h = harness({ capability, ...options });
  h.api.onStart();
  h.advance(1000);
  h.control("/apps?ids=AppA");
  assert.equal(h.control("/watch?id=AppA").watched, "AppA");
  h.statuses.set("AppA", { running: true, visible: true });
  return h;
}

// Seen on a 2025 Frame (Tizen 10): after a cold boot the launcher opened Netflix, and the fallback
// covered it because the TV type resolved only 28 s after the service started.
test("the boot launch never covers an app opened from the launcher", () => {
  for (const capability of ["http-error", false]) {
    for (const visible of [true, false]) {
      const h = openedBeforeDetection(capability);
      h.statuses.set("AppA", { running: true, visible });
      h.advance(30000);
      assert.equal(h.launches.length, 0);
    }
  }
});

test("Home from an app returns once through the boot fallback while the TV type is unknown", () => {
  for (const pressedAt of [5000, 20000]) {
    const h = openedBeforeDetection();
    h.advance(pressedAt);
    h.statuses.set("AppA", { running: true, visible: false });
    h.advance(1000);
    assert.equal(h.launches.length, 0);
    for (let waited = 0; waited < 10000 && !h.launches.length; waited += 100) h.advance(100);
    assert.equal(h.launches.length, 1);
    h.statuses.set(SELF, { running: true, visible: false });
    h.statuses.set("AppA", { running: false, visible: false });
    h.advance(20000);
    assert.equal(h.launches.length, 1, "no reclaim while the type is unknown");
  }
});

test("the held boot fallback follows a visible app that replaces the watched app", () => {
  const h = openedBeforeDetection();
  h.control("/apps?ids=AppA,AppB");
  h.statuses.set("AppB", { running: false, visible: false });
  h.advance(20000);
  assert.equal(h.state().seen, true);
  assert.equal(h.launches.length, 0);

  h.statuses.set("AppA", { running: true, visible: false });
  h.statuses.set("AppB", { running: true, visible: true });
  h.advance(5000);
  assert.equal(h.launches.length, 0, "the fallback must leave AppB on screen");
  assert.equal(h.state().watched, "AppB");

  h.statuses.set("AppB", { running: true, visible: false });
  h.advance(5000);
  assert.equal(h.launches.length, 1, "Home from AppB should open the launcher");
});

test("the held boot fallback waits for app status and ignores apps started in the background", () => {
  const h = openedBeforeDetection();
  h.control("/apps?ids=AppA,AppB");
  h.statuses.set("AppB", "error");
  h.advance(20000);
  assert.equal(h.state().seen, true);

  h.statuses.set("AppA", { running: true, visible: false });
  h.advance(5000);
  assert.equal(h.launches.length, 0, "an incomplete inventory must leave the fallback waiting");

  h.statuses.set("AppB", { running: true, visible: false });
  h.advance(5000);
  assert.equal(h.launches.length, 1, "an app running in the background should not block Home");
});

test("the held boot fallback checks for apps that become visible during an inventory scan", () => {
  for (const visibleId of ["AppA", "AppB"]) {
    const h = openedBeforeDetection();
    h.control("/apps?ids=AppB,SlowApp"); // The watched app need not be in the inventory.
    h.statuses.set("AppB", { running: false, visible: false });
    h.statuses.set("SlowApp", { running: false, visible: false });
    h.advance(20000);
    assert.equal(h.state().seen, true);

    h.statuses.set("AppA", { running: true, visible: false });
    h.hold("SlowApp");
    h.advance(2000);
    const pending = h.pendingRequest("SlowApp");
    assert.ok(pending, "the first scan is still waiting for SlowApp");

    h.statuses.set(visibleId, { running: true, visible: true });
    h.release("SlowApp");
    h.respond(pending);
    h.advance(0);
    assert.equal(h.launches.length, 0, "an app is now visible");
    assert.equal(h.state().watched, visibleId);
  }
});

test("the held boot fallback waits for a complete inventory after an unseen app closes", () => {
  const h = openedBeforeDetection();
  h.control("/apps?ids=AppA,AppB,UnavailableApp");
  h.statuses.set("AppA", { running: true, visible: false });
  h.statuses.set("AppB", { running: false, visible: false });
  h.statuses.set("UnavailableApp", "error");
  h.advance(20000);
  assert.equal(h.state().seen, false);

  h.statuses.set("AppA", { running: false, visible: false });
  h.advance(5000);
  assert.equal(h.state().watched, null);
  assert.equal(h.launches.length, 0);

  h.statuses.set("AppB", { running: true, visible: true });
  h.advance(300);
  assert.equal(h.state().watched, "AppB", "a partial scan can still find a visible app");
  assert.equal(h.launches.length, 0);

  h.statuses.set("AppB", { running: true, visible: false });
  h.statuses.set("UnavailableApp", { running: false, visible: false });
  h.advance(5000);
  assert.equal(h.launches.length, 1);
});

test("Home pressed during the boot delay still returns", () => {
  for (const capability of ["http-error", false]) {
    const h = openedBeforeDetection(capability);
    h.advance(1000);
    h.statuses.set("AppA", { running: true, visible: false });
    h.advance(20000);
    assert.equal(h.launches.length, 1);
  }
});

test("a held boot fallback is dropped once the launcher is back", () => {
  const h = openedBeforeDetection();
  h.advance(20000);
  h.statuses.set("AppA", { running: true, visible: false });
  h.statuses.set(SELF, { running: true, visible: true });
  h.control("/home");
  h.advance(1000);
  h.statuses.set(SELF, { running: true, visible: false });
  h.advance(20000);
  assert.equal(h.launches.length, 0);
});

test("a held boot fallback is dropped when the opened app never covers the launcher", () => {
  const h = openedBeforeDetection();
  h.statuses.set("AppA", { running: false, visible: false });
  h.statuses.set(SELF, { running: true, visible: true });
  h.advance(9000);
  h.control("/watch?id=AppA");
  h.advance(11000);
  h.statuses.set(SELF, { running: true, visible: false });
  h.advance(20000);
  assert.equal(h.launches.length, 0);
});

test("an app that closes before the TV type is known leaves the boot fallback to run", () => {
  const h = openedBeforeDetection();
  h.statuses.set("AppA", { running: true, visible: false });
  h.advance(20000);
  assert.equal(h.launches.length, 0);
  h.statuses.set("AppA", { running: false, visible: false });
  h.advance(5000);
  assert.equal(h.launches.length, 1);
});

test("Home pressed before a Frame is detected returns through the Art guard", () => {
  const h = openedBeforeDetection();
  h.advance(5000);
  h.statuses.set("AppA", { running: true, visible: false });
  h.setCapability(true);
  h.advance(5000);
  h.setArt("off");
  candidate(h);
  passFirst(h);
  h.answerArt("off");
  h.advance(0);
  assert.equal(h.launches.length, 1);
});

test("the held boot fallback leaves a console alone that takes the screen from the app", () => {
  const h = openedBeforeDetection("http-error", { inputs: { 1: { name: PS5, on: false } } });
  h.advance(20000);
  h.setInput(1, PS5, true);
  h.advance(10000); // its picture takes a while
  h.show();
  h.advance(60000);
  assert.equal(h.launches.length, 0);
  assert.equal(h.state().input.key, "HDMI:1");
  h.setCapability(false); // the TV answers by now, also that it is on
  h.setInput(1, PS5, false);
  h.advance(9000);
  assert.equal(h.launches.length, 1, "and the launcher returns once it is off");
});

test("on Tizen 10 an app opened before the TV type is known stays, and Home in it returns", () => {
  for (const knownAfter of [2000, 28000, Infinity]) {
    const h = harness({ capability: "http-error", platform: "10.0", inputs: {} });
    for (const id of [NETFLIX, YOUTUBE]) h.statuses.set(id, { running: false, visible: false });
    h.api.onStart();
    h.advance(1000);
    h.control("/apps?ids=" + [NETFLIX, YOUTUBE].join(","));
    h.control("/watch?id=" + NETFLIX);
    h.show(NETFLIX);
    h.advance(Math.min(knownAfter, 60000));
    if (knownAfter !== Infinity) h.setCapability(false);
    h.advance(60000);
    assert.equal(h.launches.length, 0, "known after " + knownAfter);
    h.show();
    h.advance(6000);
    assert.equal(h.launches.length, 1, "known after " + knownAfter);
  }
});

// The original refuses a watch until it has read the Home mode, and has the launcher page wait for that. This
// helper takes it at once, so there is nothing to wait for.
test("an app opened while the Home mode still loads is followed like any other", () => {
  for (const capability of ["http-error", false]) {
    const h = harness({ capability, holdStorage: true });
    h.api.onStart();
    h.advance(1000);
    h.statuses.set("AppA", { running: true, visible: true });
    h.control("/apps?ids=AppA");
    const reply = h.control("/watch?id=AppA");
    assert.equal(reply.watched, "AppA");
    assert.notEqual(reply.homeReady, false);
    h.releaseStorage();
    h.advance(20000);
    assert.equal(h.launches.length, 0);
    h.statuses.set("AppA", { running: true, visible: false });
    h.advance(5000);
    assert.equal(h.launches.length, 1, "Home returns");
  }
});

// Tizen 10 ends background services and may start them again while an app or input is on screen.
function restarted(prepare, options = {}) {
  const stored = new Map();
  const before = harness({ capability: false, bootedAt: 700000, stored });
  before.api.onStart();
  before.advance(4000);
  before.control("/apps?ids=AppA,AppB");
  prepare(before);
  before.advance(200);
  const after = harness({ capability: false, bootedAt: 700000, stored, ...options });
  return { before, after };
}

test("a watcher restarted mid-session leaves an external input on screen", () => {
  const { after: h } = restarted((before) => before.control("/leave"));
  h.api.onStart();
  h.advance(30000);
  assert.equal(h.launches.length, 0);
  assert.equal(h.state().leaving, true);
});

test("a watcher restarted under an open app keeps it and still returns on Home", () => {
  const { after: h } = restarted((before) => {
    before.control("/watch?id=AppA");
    before.statuses.set(SELF, { running: true, visible: false });
    before.statuses.set("AppA", { running: true, visible: true });
    before.advance(4000);
  });
  h.statuses.set("AppA", { running: true, visible: true });
  h.api.onStart();
  h.advance(30000);
  assert.equal(h.launches.length, 0, "the app stays on screen");
  h.statuses.set("AppA", { running: true, visible: false });
  h.advance(3000);
  assert.equal(h.launches.length, 1, "Home returns to the launcher");
});

test("a restarted watcher trusts the visible app over the saved one", () => {
  const { after: h } = restarted((before) => {
    before.control("/watch?id=AppA");
    before.statuses.set(SELF, { running: true, visible: false });
    before.statuses.set("AppA", { running: true, visible: true });
    before.advance(4000);
  });
  h.statuses.set("AppB", { running: true, visible: true });
  h.api.onStart();
  h.advance(30000);
  assert.equal(h.launches.length, 0);
  assert.equal(h.state().watched, "AppB");
});

test("a saved session from before a power cut does not stop the boot launch", () => {
  const { after: h } = restarted((before) => before.control("/leave"), { bootedAt: 990000 });
  h.api.onStart();
  h.advance(4000);
  assert.equal(h.launches.length, 1);
});

test("a report from the launcher wins over the saved session", () => {
  const { after: h } = restarted((before) => before.control("/leave"), { holdStorage: true });
  h.api.onStart();
  h.control("/home");
  h.releaseStorage();
  h.advance(0);
  assert.equal(h.state().leaving, false);
});

test("a watched app the TV does not know by that ID hands over to its visible store ID", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(4000);
  h.control("/apps?ids=AppA,3201512006963");
  h.control("/watch?id=AppA");
  h.statuses.set(SELF, { running: true, visible: false });
  h.statuses.set("3201512006963", { running: true, visible: true });
  h.advance(7000);
  assert.equal(h.state().watched, "3201512006963");
  const launches = h.launches.length;
  h.statuses.set("3201512006963", { running: true, visible: false });
  h.advance(3000);
  assert.equal(h.launches.length, launches + 1);
});

// External inputs look the same as Samsung Home: the launcher is hidden and no app is visible.
const SAMSUNG_HOME = "com.samsung.tv.csfs";

function tizen10(options = {}) {
  const h = harness({ capability: false, platform: "10.0", inputs: {}, ...options });
  h.statuses.set(NETFLIX, { running: false, visible: false });
  h.statuses.set(YOUTUBE, { running: false, visible: false });
  if (options.samsungHome) h.statuses.set(SAMSUNG_HOME, options.samsungHome);
  h.api.onStart();
  h.advance(4000);
  h.control("/apps?ids=" + [NETFLIX, YOUTUBE].join(","));
  h.control("/home");
  h.advance(60000);
  assert.equal(h.launches.length, 1, "only the boot launch");
  return h;
}
function openHdmi(h, on = true) {
  h.setInput(1, PS5, on);
  h.control("/leave?input=HDMI%3A1");
  h.show();
}

test("the launcher returns when the device behind an open input is switched off", () => {
  const h = tizen10();
  openHdmi(h, false); // the tile wakes the console
  h.advance(30000);
  h.setInput(1, PS5, true);
  h.advance(3600000);
  assert.equal(h.launches.length, 1, "nothing covers the game");
  h.setInput(1, PS5, false);
  h.advance(2500);
  h.setInput(1, PS5, true);
  h.advance(60000);
  assert.equal(h.launches.length, 1, "a console can drop its signal for a moment");
  h.setInput(1, PS5, false);
  h.advance(9000);
  assert.equal(h.launches.length, 2);
  assert.equal(h.state().leaving, false);
});

test("a console that goes off before the helper could read the inputs is noticed too", () => {
  for (const [name, path, launches] of [
    ["the launcher page saw it on", "/leave?input=HDMI:1&on=1", 3],
    ["it is still starting", "/leave?input=HDMI:1", 2],
  ]) {
    const h = asleep();
    h.setInput(1, PS5, true);
    h.advance(4000);
    assert.equal(h.launches.length, 2);
    h.control("/home");
    h.control(path);
    h.show();
    h.setInput(1, PS5, false);
    h.advance(40000);
    assert.equal(h.launches.length, launches, name);
  }
});

test("a console that dropped its signal for longer once gets more time from then on", () => {
  const stored = new Map();
  const h = tizen10({ stored });
  const drop = (ms) => {
    h.setInput(1, PS5, false);
    h.advance(ms);
    h.setInput(1, PS5, true);
    h.advance(3000);
  };
  openHdmi(h);
  h.advance(60000);
  assert.equal(h.state().signalDrops, false);
  drop(9000);
  assert.equal(h.launches.length, 2, "it looked switched off");
  const told = h.control("/home");
  assert.ok(told.awaitConsoleMs > 5000 && told.awaitConsoleMs < 15000, "so the launcher page gives the screen back");
  assert.equal(told.consoleDelayMs, 3000, "to one that stays on");
  h.control("/leave?input=HDMI:1&on=1");
  h.show();
  assert.equal(h.state().signalDrops, true);
  const learned = h.state().guard.history.filter(({ detail }) => /only dropped its signal/.test(detail));
  assert.equal(learned.length, 1);
  h.advance(60000);
  drop(6500);
  assert.equal(h.launches.length, 2);
  h.setInput(1, PS5, false);
  h.advance(15000);
  assert.equal(h.launches.length, 3, "and one that stays off still ends it");
  assert.match([...stored.values()].join(), /"signalDrops":true/, "also after a restart");

  const again = tizen10();
  openHdmi(again);
  again.advance(60000);
  again.setInput(1, PS5, false);
  again.advance(60000);
  openHdmi(again);
  assert.equal(again.state().signalDrops, false, "somebody switched it on again later");
});

test("an open input stays while another device is on, the TV is in standby or an app took over", () => {
  const cable = tizen10({ inputs: { 2: { name: "Cable box", on: true } } });
  openHdmi(cable);
  cable.advance(10000);
  cable.setInput(1, PS5, false);
  cable.advance(60000);
  assert.equal(cable.launches.length, 1, "the other device may be on screen");

  const standby = tizen10();
  openHdmi(standby);
  standby.advance(10000);
  standby.setPowerState("standby");
  standby.setInput(1, PS5, false);
  standby.advance(60000);
  assert.equal(standby.launches.length, 1, "the TV is not woken");

  const app = tizen10();
  openHdmi(app);
  app.advance(10000);
  app.show(NETFLIX); // the Netflix button on the remote
  app.setInput(1, PS5, false);
  app.advance(60000);
  assert.equal(app.launches.length, 1);
  assert.equal(app.state().watched, NETFLIX);
  app.show();
  app.advance(3000);
  assert.equal(app.launches.length, 2, "Home in that app returns to the launcher");
});

test("a console that is switched on keeps the screen it takes from the launcher or an app", () => {
  for (const app of [null, NETFLIX]) {
    const h = tizen10({ inputs: { 1: { name: PS5, on: false } } });
    if (app) {
      h.control("/watch?id=" + app);
      h.show(app);
      h.advance(20000);
    }
    h.setInput(1, PS5, true);
    h.advance(10000); // its picture takes a while
    h.show();
    h.advance(60000);
    assert.equal(h.launches.length, 1);
    assert.equal(h.state().input.key, "HDMI:1");
  }
});

test("an input picked again in Samsung's Source menu stays on screen", () => {
  for (const { name, tries } of [
    { name: PS5, tries: 2 },
    { name: "Cable box", tries: 3 },
  ]) {
    const h = tizen10();
    h.setInput(1, name, true);
    h.advance(60000);
    for (let attempt = 1; attempt <= tries; attempt += 1) {
      h.show();
      h.advance(5000);
      assert.equal(h.launches.length, 1 + Math.min(attempt, tries - 1), name + " " + attempt);
    }
    h.advance(60000);
    assert.equal(h.launches.length, tries);
  }
});

test("Home leaves an input only on a TV that has shown it reports Samsung Home", () => {
  for (const { name, before, after, returns } of [
    { name: "reported", before: false, after: true, returns: true },
    { name: "always visible", before: true, after: true, returns: false },
    { name: "never visible", before: false, after: false, returns: false },
  ]) {
    const h = tizen10({ samsungHome: { running: true, visible: before } });
    openHdmi(h);
    h.statuses.set(SAMSUNG_HOME, { running: true, visible: before });
    h.advance(600000);
    assert.equal(h.launches.length, 1, name + ": nothing covers the game");
    h.statuses.set(SAMSUNG_HOME, { running: true, visible: after });
    h.advance(6000);
    assert.equal(h.launches.length, returns ? 2 : 1, name);
  }
});

test("a Samsung Home report that keeps covering a game is not trusted a fourth time", () => {
  const stored = new Map();
  const h = tizen10({ stored, samsungHome: { running: true, visible: false } });
  const misread = () => {
    const before = h.launches.length;
    openHdmi(h);
    h.advance(10000);
    h.statuses.set(SAMSUNG_HOME, { running: true, visible: true }); // only the volume panel, say
    for (let wait = 0; wait < 60 && h.launches.length === before; wait += 1) h.advance(100);
    h.statuses.set(SAMSUNG_HOME, { running: true, visible: false });
    h.advance(3000);
    return h.launches.length;
  };
  assert.deepEqual([misread(), misread(), misread(), misread(), misread()], [2, 3, 4, 4, 4]);
  assert.match([...stored.values()].join(), /"rejected":\["com.samsung.tv.csfs"\]/, "also after a restart");
});

test("Home returns after Samsung starts YouTube in the background, and a loading app is left alone", () => {
  const h = tizen10();
  h.show();
  h.statuses.set(YOUTUBE, { running: true, visible: false });
  h.advance(4000);
  assert.equal(h.launches.length, 1, "it may still be loading");
  h.advance(3000);
  assert.equal(h.launches.length, 2);

  const slow = tizen10();
  slow.show();
  slow.statuses.set(NETFLIX, { running: true, visible: false });
  slow.advance(4000);
  slow.show(NETFLIX);
  slow.advance(60000);
  assert.equal(slow.launches.length, 1);
  assert.equal(slow.state().watched, NETFLIX);
});

test("nothing is launched while the TV is in standby", () => {
  const h = tizen10();
  h.setPowerState("standby");
  h.show();
  h.advance(60000);
  assert.equal(h.launches.length, 1);
  h.setPowerState("on");
  h.advance(6000);
  assert.equal(h.launches.length, 2, "the launcher opens once the TV is on");
});

test("after standby the launcher opens again, also for a console that woke the TV", () => {
  for (const { before, console } of [
    { before: "/leave", console: false },
    { before: "/leave?input=TV", console: false },
    { before: "/leave?input=HDMI:1", console: false },
    { before: "/watch?id=" + NETFLIX, console: false },
    { before: "/watch?id=unknown.App", console: false },
    { before: "/leave?input=HDMI:1", console: true },
    { before: "/leave?input=TV", console: true },
    { before: "/watch?id=" + NETFLIX, console: true },
  ]) {
    const h = tizen10();
    h.setInput(1, PS5, true);
    h.control(before);
    h.show(before.endsWith(NETFLIX) ? NETFLIX : null);
    h.advance(10000);
    h.suspend(8 * 3600000);
    h.setInput(1, PS5, console);
    h.show();
    h.advance(20000);
    assert.equal(h.launches.length, 2, before + (console ? " and a console" : ""));
  }
});

test("a TV that is switched on again before it suspends anything is not kept waiting", () => {
  for (const { name, console: woken } of [
    { name: "after the launcher" },
    { name: "after a game" },
    { name: "after a game, by the console", console: true },
  ]) {
    const game = name !== "after the launcher";
    const h = tizen10({ inputs: { 1: { name: PS5, on: game } } });
    h.advance(20000);
    if (game) {
      h.control("/leave?input=HDMI:1");
      h.show();
      h.advance(60000);
      h.control("/hidden");
    }
    h.setPowerState("standby");
    h.setInput(1, PS5, false); // the TV switches it off
    h.show();
    h.advance(90000);
    assert.equal(h.launches.length, 1, name);
    const onAt = h.now();
    h.setInput(1, PS5, !!woken);
    h.setPowerState("on");
    h.advance(15000);
    assert.equal(h.launches.length, 2, name);
    assert.ok(h.launches[1].at - onAt < 1200, `${name}: ${h.launches[1].at - onAt} ms`);
  }
});

test("a corrected clock is not mistaken for standby", () => {
  for (const ms of [-600000, 600000]) {
    const h = tizen10({ bootedAt: 990000 });
    h.control("/watch?id=unknown.App");
    h.show();
    h.advance(5000);
    h.suspend(ms, true);
    h.advance(60000);
    assert.equal(h.launches.length, 1, "the open app is kept");
    h.control("/watch?id=" + NETFLIX);
    h.show(NETFLIX);
    h.advance(20000);
    h.show();
    h.advance(3000);
    assert.equal(h.launches.length, 2, "Home still returns at once");
  }
});

test("a TV too busy to answer is asked again before the launcher covers anything", () => {
  const h = tizen10();
  h.show();
  h.statuses.set(NETFLIX, "error");
  h.advance(4000);
  assert.equal(h.launches.length, 1, "an app may be opening");
  h.show(NETFLIX);
  h.advance(20000);
  assert.equal(h.launches.length, 1);
  assert.equal(h.state().watched, NETFLIX);

  const failing = tizen10();
  failing.show();
  failing.statuses.set(NETFLIX, "error");
  failing.advance(7000);
  assert.equal(failing.launches.length, 2, "one failing status does not hold up Home for good");
});

test("a spare copy of the service takes over when the TV ends the active one", () => {
  const stored = new Map();
  let taken = true;
  const active = tizen10({ stored, bootedAt: 990000 });
  active.control("/watch?id=" + NETFLIX);
  active.show(NETFLIX);
  active.advance(5000);
  const h = harness({ capability: false, platform: "10.0", stored, bootedAt: 990000, portInUse: () => taken });
  h.statuses.set(NETFLIX, { running: true, visible: true });
  h.api.onStart();
  h.advance(60000);
  assert.equal(h.requests.length, 0, "the spare copy waits");
  taken = false;
  h.advance(500);
  assert.equal(h.state().watched, NETFLIX, "at once, because the launcher may be about to open an app");
  h.advance(9500);
  assert.equal(h.launches.length, 0, "it does not cover the app");
  h.show();
  h.advance(5000);
  assert.equal(h.launches.length, 1);
});

test("the launcher's reply does not wait for storage", () => {
  const stored = new Map();
  const h = tizen10({ stored });
  h.advance(1000);
  const before = JSON.stringify([...stored]);
  h.control("/watch?id=" + NETFLIX);
  assert.equal(JSON.stringify([...stored]), before);
  h.advance(100);
  assert.match([...stored.values()].join(), new RegExp('"watched":"' + NETFLIX));
});

test("Tizen 10 is asked once for app IDs that it does not know", () => {
  const h = tizen10();
  h.control("/apps?ids=abc.App," + NETFLIX);
  h.requests.length = 0;
  h.advance(120000);
  const asked = (id) => h.requests.filter(({ options }) => options.path.endsWith("/" + id)).length;
  assert.equal(asked("abc.App"), 1);
  assert.ok(asked(NETFLIX) > 1);
});

test("Frame TVs leave the boot launch to the guarded watcher", () => {
  const h = harness();
  h.api.onStart();
  h.advance(0);
  h.setArt("on");
  h.advance(20000);
  assert.equal(h.launches.length, 0);
});

// Seen on a 2022 Q60B (Tizen 6.5): a third-party player runs but never reports itself visible.
test("an app that never reports visible holds Home only while it is running", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(8000);
  assert.equal(h.launches.length, 1);
  h.statuses.set("AppA", { running: true, visible: false });
  h.control("/apps?ids=AppA");
  h.control("/watch?id=AppA");
  h.statuses.set(SELF, { running: true, visible: false });
  h.advance(20000);
  assert.equal(h.launches.length, 1, "an unseen running app is never interrupted");
  assert.equal(h.state().watched, "AppA");
  h.statuses.set("AppA", { running: false, visible: false }); // closed, e.g. with Back
  h.advance(1200);
  assert.equal(h.launches.length, 1, "a stop must hold before the watch is dropped");
  h.advance(1200);
  assert.equal(h.launches.length, 2);
  assert.ok(
    h.state().guard.history.some((item) => item.kind === "unwatched" && item.detail === "AppA stopped running"),
  );
  assert.equal(h.state().watched, null);
});

test("a watch survives the moment before the opened app covers the launcher", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(8000);
  h.statuses.set("AppA", { running: true, visible: false }); // already running in the background
  h.control("/apps?ids=AppA");
  h.advance(6000);
  h.control("/watch?id=AppA");
  h.advance(1500); // the launcher is still on screen while AppA comes up
  h.statuses.set(SELF, { running: true, visible: false });
  h.advance(20000);
  assert.equal(h.launches.length, 1, "the launcher must not cover the app it just opened");
  assert.equal(h.state().watched, "AppA");
});

test("a watch for an app that never opened clears while the launcher stays on screen", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(8000);
  h.control("/watch?id=AppA"); // the launch failed, so the launcher never left the screen
  h.advance(9000);
  assert.equal(h.state().watched, "AppA");
  h.advance(1500);
  assert.equal(h.state().watched, null);
});

test("a brief not-running reading does not drop a watched app", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(8000);
  h.statuses.set("AppA", { running: true, visible: false });
  h.control("/apps?ids=AppA");
  h.control("/watch?id=AppA");
  h.statuses.set(SELF, { running: true, visible: false });
  h.advance(5000);
  h.statuses.set("AppA", { running: false, visible: false });
  h.advance(600);
  h.statuses.set("AppA", { running: true, visible: false });
  h.advance(10000);
  assert.equal(h.launches.length, 1);
  assert.equal(h.state().watched, "AppA");
});

test("a watched app that never reports running is never covered", () => {
  // Status replies may say running:false for an app that is on screen; only a seen stop counts.
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(8000);
  h.statuses.set("AppA", { running: false, visible: false });
  h.control("/apps?ids=AppA");
  h.control("/watch?id=AppA");
  h.statuses.set(SELF, { running: true, visible: false });
  h.advance(30000);
  assert.equal(h.launches.length, 1);
  assert.equal(h.state().watched, "AppA");
});

test("an unseen watched app hands Home over to an app that reports visible", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(8000);
  h.statuses.set("AppA", { running: true, visible: false });
  h.statuses.set("AppB", { running: false, visible: false });
  h.control("/apps?ids=AppA,AppB");
  h.control("/watch?id=AppA");
  h.statuses.set(SELF, { running: true, visible: false });
  h.advance(5000);
  h.statuses.set("AppB", { running: true, visible: true }); // opened from Samsung Home
  h.advance(2500);
  assert.equal(h.state().watched, "AppB");
  assert.equal(h.state().seen, true);
  assert.equal(h.launches.length, 1);
  h.statuses.set("AppB", { running: true, visible: false }); // Home pressed in AppB
  h.advance(1800);
  assert.equal(h.launches.length, 2);
});

test("Frame TVs keep the Art guard after a watched app closes", () => {
  const h = ready();
  h.statuses.set("AppA", { running: true, visible: false });
  h.control("/apps?ids=AppA");
  h.control("/watch?id=AppA");
  h.advance(12000);
  assert.equal(h.artReplies.length, 0, "an unseen running app is left alone");
  h.statuses.set("AppA", { running: false, visible: false });
  h.advance(4500);
  assert.equal(h.launches.length, 0, "no launch without fresh Art replies");
  assert.equal(h.artReplies.length, 1);
});

test("native mode survives restart with no API polling, Art client or boot launch", () => {
  const h = ready();
  assert.equal(h.handoff("hold").code, 200);
  assert.equal(h.handoff("native").code, 200);
  h.control("/watch?id=AppB");
  h.control("/home");
  const requests = h.requests.length;
  h.advance(60000);
  assert.equal(h.launches.length, 0);
  assert.equal(h.requests.length, requests);
  const restarted = harness({ stored: h.stored, capability: false });
  restarted.api.onStart();
  restarted.advance(60000);
  assert.equal(restarted.state().homeControl.mode, "native");
  assert.equal(restarted.requests.length, 0);
  assert.equal(restarted.launches.length, 0);
  assert.equal(restarted.art.starts, 0);
});

test("a pending handoff survives restart with the watcher suppressed", () => {
  const h = ready();
  h.handoff("hold");
  const restarted = harness({ stored: h.stored, capability: false });
  restarted.api.onStart();
  restarted.control("/home");
  restarted.control("/watch?id=AppB");
  restarted.advance(60000);
  assert.equal(restarted.state().homeControl.mode, "hold");
  assert.equal(restarted.requests.length, 0);
  assert.equal(restarted.launches.length, 0);
});

test("handoff invalidates late Art replies and pending non-Frame boot timers", () => {
  const h = ready();
  candidate(h);
  passFirst(h);
  h.handoff("hold");
  h.answerArt("off");
  h.advance(60000);
  assert.equal(h.launches.length, 0);
  const plain = harness({ capability: false });
  plain.api.onStart();
  plain.advance(0);
  plain.handoff("hold");
  plain.advance(60000);
  assert.equal(plain.launches.length, 0);
});

test("restore reenables normal watching only after a committed hold-to-watcher transition", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(0);
  h.handoff("hold");
  h.handoff("native");
  assert.equal(h.handoff("watcher").code, 409, "native cannot skip the restore hold");
  h.handoff("hold", "c".repeat(32));
  h.handoff("watcher");
  h.advance(3000);
  assert.equal(h.state().homeControl.mode, "watcher");
  assert.equal(h.launches.length, 1);
});

test("mode control rejects browser requests, stale transactions and oversized bodies", () => {
  const h = ready();
  for (const overrides of [
    { method: "GET" },
    { headers: {} },
    {
      headers: {
        origin: "https://example.com",
        "x-aerotizen-home": "1",
        "content-type": "application/json",
      },
    },
  ]) {
    assert.notEqual(h.post({}, overrides).code, 200);
  }
  assert.equal(h.post("x".repeat(4097)).code, 413);
  assert.equal(h.post({ expected_mode: "native", mode: "hold" }).code, 409);
  assert.equal(h.state().homeControl.mode, "watcher");
});

test("missing persistence refuses the handoff; failed persistence blocks all launches", () => {
  const old = harness({ noPreference: true, capability: false });
  old.api.onStart();
  old.advance(0);
  assert.equal(old.handoff("hold").code, 409);
  assert.equal(old.state().homeControl.persistent, false);
  const h = harness({ failStorage: true, capability: false });
  h.api.onStart();
  h.advance(0);
  assert.equal(h.handoff("hold").code, 409);
  assert.equal(h.state().homeControl.mode, "blocked");
  h.advance(60000);
  assert.equal(h.launches.length, 0);
});

test("corrupt saved mode fails closed at service startup", () => {
  const stored = new Map([["aerotizen.home-routing.v1", "{bad json"]]);
  const h = harness({ stored, capability: false });
  h.api.onStart();
  h.advance(60000);
  assert.equal(h.state().homeControl.mode, "blocked");
  assert.equal(h.launches.length, 0);
  assert.equal(h.requests.length, 0);
});

test("startup diagnostics cannot restart native polling or launch an app", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(0);
  h.handoff("hold");
  h.handoff("native");
  const trace = { script_at: 123, marks: [{ name: "home-rendered", ms: 9 }] };
  const before = h.requests.length;
  h.control("/startup?data=" + encodeURIComponent(JSON.stringify(trace)));
  h.control("/startup?data={broken");
  h.advance(60000);
  assert.deepEqual(JSON.parse(JSON.stringify(h.state().startup)), trace);
  assert.equal(h.requests.length, before);
  assert.equal(h.launches.length, 0);
  assert.equal(h.art.starts, 0);
  assert.equal(h.state().homeControl.mode, "native");
});

test("diagnostics enforce read access and batch limits without changing native Home mode", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(0);
  h.handoff("hold");
  h.handoff("native");
  function request(method, url, headers, data) {
    const req = new EventEmitter();
    Object.assign(req, { method, url, headers });
    let code, body;
    h.servers[0].handler(req, {
      writeHead(value) {
        code = value;
      },
      end(value) {
        body = JSON.parse(value);
      },
    });
    if (data !== undefined) req.emit("data", typeof data === "string" ? data : JSON.stringify(data));
    req.emit("end");
    return { code, body };
  }
  const event = {
    id: "ui-event-1",
    at: 12,
    source: "ui",
    event: "ui.appcontrol",
    data: { password: "PRIVATE", action: "home" },
  };
  const before = h.requests.length;
  assert.equal(request("GET", "/diagnostics/logs", {}).code, 403);
  assert.equal(
    request("GET", "/diagnostics/logs", {
      origin: "https://evil.test",
      "x-aerotizen-diagnostics": "1",
    }).code,
    403,
  );
  assert.equal(request("POST", "/diagnostics/events", { origin: "https://evil.test" }, [event]).code, 403);
  assert.equal(request("POST", "/diagnostics/events", { origin: "null" }, [event]).code, 200);
  assert.equal(request("POST", "/diagnostics/events", {}, [Object.assign({}, event, { source: "service" })]).code, 400);
  assert.equal(request("POST", "/diagnostics/events", {}, Array(25).fill(event)).code, 400);
  assert.equal(request("POST", "/diagnostics/events", {}, "x".repeat(16385)).code, 413);
  assert.equal(
    request(
      "POST",
      "/diagnostics/events",
      {},
      {
        schema_version: 1,
        records: [event],
        version: "2.4.0",
        build: { build_id: "a".repeat(64) },
        health: { storage: "failed", discarded: 2 },
        queued: 1,
      },
    ).code,
    200,
  );
  const logs = request("GET", "/diagnostics/logs", { "x-aerotizen-diagnostics": "1" });
  assert.equal(logs.code, 200);
  assert.equal(logs.body.schema_version, 1);
  assert.equal(logs.body.ui.health.discarded, 2);
  assert.equal(logs.body.environment.tizen, "9.0.0");
  assert.ok(logs.body.records.some((item) => item.event === event.event));
  assert.ok(!JSON.stringify(logs.body).includes("PRIVATE"));
  h.advance(60000);
  assert.equal(h.requests.length, before);
  assert.equal(h.launches.length, 0);
  assert.equal(h.art.starts, 0);
  assert.equal(h.state().homeControl.mode, "native");
});

test("pending diagnostic storage does not delay Home requests or native mode control", () => {
  const saves = [],
    completions = [];
  const h = harness({
    capability: false,
    diagnosticsStorage: {
      load: (done) => done(null, null),
      save: (value, done) => {
        saves.push(value);
        completions.push(done);
      },
    },
  });
  h.api.onStart();
  h.advance(0);
  h.handoff("hold");
  h.handoff("native");
  assert.equal(saves.length, 0);
  h.advance(500);
  assert.equal(saves.length, 1);
  const before = h.requests.length;
  assert.equal(h.control("/home").homeControl.mode, "native");
  assert.equal(h.handoff("hold", "c".repeat(32)).code, 200);
  assert.equal(h.handoff("native", "c".repeat(32)).code, 200);
  h.advance(60000);
  assert.equal(saves.length, 1);
  assert.equal(h.requests.length, before);
  assert.equal(h.launches.length, 0);
  assert.equal(h.state().heartbeats, 0);
  let logs;
  h.servers[0].handler(
    { method: "GET", url: "/diagnostics/logs", headers: { "x-aerotizen-diagnostics": "1" } },
    {
      writeHead(status) {
        assert.equal(status, 200);
      },
      end(data) {
        logs = JSON.parse(data);
      },
    },
  );
  assert.ok(logs.records.some((item) => item.event === "service.request" && item.data.action === "home"));
  completions.shift()(null);
  h.advance(500);
  assert.equal(saves.length, 2);
});

test("the watcher starts and exports diagnostics when the optional IP Control module fails to load", () => {
  const h = harness({ capability: false, ipControlLoadError: new ReferenceError("PRIVATE") });
  h.api.onStart();
  h.advance(0);
  assert.equal(h.state().homeControl.mode, "watcher");
  const logs = h.control("/diagnostics/logs", { "x-aerotizen-diagnostics": "1" });
  const failure = logs.records.find(({ event }) => event === "ip_control.start_failed");
  assert.deepEqual(failure.data, { reason: "ip_control_initialization_failed", error: "ReferenceError" });
  h.advance(30000);
  assert.ok(h.state().heartbeats > 0);
});

test("repeated app query fields cannot clear inventory or an active watch", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.control("/apps?ids=active.app,other.app");
  h.control("/watch?id=active.app");
  const before = h.control();
  for (const path of ["/watch?id=other.app&id=second.app", "/apps?ids=other.app&ids=second.app"]) {
    assert.equal(h.control(path).error, "Invalid app identifiers");
    const after = h.control();
    assert.deepEqual(after.apps, before.apps);
    assert.equal(after.watched, before.watched);
    assert.equal(after.epoch, before.epoch);
    assert.equal(after.watchAt, before.watchAt);
  }
  h.api.onExit();
});

test("a slow app inventory is asked for a few statuses at a time", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  const ids = ["slow.a", "slow.b", "slow.c", "slow.d", "slow.e", "slow.f", "slow.g", "slow.h"];
  ids.forEach((id) => h.statuses.set(id, { running: false, visible: false }));
  h.advance(3300);
  assert.equal(h.launches.length, 1, "only the boot launch has happened");
  ids.forEach((id) => h.hold(id));
  h.control("/apps?ids=" + ids.join(","));
  h.advance(400);
  const statuses = () => h.requests.filter((item) => ids.some((id) => item.options.path.endsWith("/" + id)));
  assert.equal(statuses().length, 4, "at most four status requests in flight");
  h.respond(h.pendingRequest("slow.a"));
  h.respond(h.pendingRequest("slow.b"));
  h.respond(h.pendingRequest("slow.c"));
  h.respond(h.pendingRequest("slow.d"));
  assert.equal(
    statuses()
      .filter((item) => !item.replied)
      .map((item) => decodeURIComponent(item.options.path.split("/").pop())).length,
    4,
    "four unanswered at a time",
  );
  assert.equal(
    statuses().some((item) => item.options.path.endsWith("/slow.e")),
    true,
  );
  h.hold(SELF);
  h.advance(2000);
  const waiting = statuses().filter((item) => !item.replied);
  assert.equal(waiting.length, 4, "no more than four status requests were ever in flight");
  waiting.forEach((item) => h.respond(item));
  h.setArt("off");
  h.advance(1000);
  assert.equal(h.launches.length, 1, "a stalled inventory never launches on a guess");
  h.api.onExit();
});

const PRIME = "3201910019365";
const DISNEY = "3201901017640";
// Netflix, opened from the launcher, has been on screen for a while.
function inNetflix(options) {
  const h = tizen10(options);
  [PRIME, DISNEY].forEach((id) => h.statuses.set(id, { running: false, visible: false }));
  h.control("/apps?ids=" + [NETFLIX, YOUTUBE, PRIME, DISNEY].join(","));
  h.advance(20000);
  h.control("/watch?id=" + NETFLIX);
  h.show(NETFLIX);
  h.advance(60000);
  assert.equal(h.launches.length, 1);
  return h;
}

test("an app opened with its button on the remote during another app is left alone while it loads", () => {
  for (const loadingMs of [0, 1000, 4000]) {
    const h = inNetflix();
    h.show();
    h.statuses.set(PRIME, { running: true, visible: false });
    h.advance(loadingMs);
    h.show(PRIME);
    h.advance(120000);
    assert.equal(h.launches.length, 1, `Prime Video took ${loadingMs} ms to load`);
    assert.equal(h.state().watched, PRIME);
    h.show();
    h.advance(3000);
    assert.equal(h.launches.length, 2, "Home in the second app returns");
  }
});

test("an app that never finishes loading does not hold Home for ever", () => {
  const h = inNetflix();
  h.show();
  h.statuses.set(PRIME, { running: true, visible: false });
  h.advance(4500);
  assert.equal(h.launches.length, 1);
  h.advance(2000);
  assert.equal(h.launches.length, 2);
});

test("Home from an app is not held up by an app that Samsung Home starts in the background", () => {
  const h = inNetflix();
  h.show();
  h.advance(600);
  h.statuses.set(YOUTUBE, { running: true, visible: false });
  h.advance(1700);
  assert.equal(h.launches.length, 2);
});

test("an app that comes on screen after the last scan is seen before the launcher opens", () => {
  const h = inNetflix();
  h.statuses.set(DISNEY, { running: true, visible: false }); // still running from earlier
  h.advance(60000);
  h.show();
  h.advance(1300);
  h.show(DISNEY);
  h.advance(60000);
  assert.equal(h.launches.length, 1);
  assert.equal(h.state().watched, DISNEY);
});

test("Home returns on a TV that takes over a second for every answer", () => {
  for (const ms of [700, 1200, 1400]) {
    const h = inNetflix();
    h.setAnswerTime(ms);
    h.advance(30000);
    assert.equal(h.launches.length, 1);
    h.show();
    h.advance(12000);
    assert.equal(h.launches.length, 2, `${ms} ms an answer`);
  }
});

test("a long app list on a sluggish TV is asked in parts, not from the start each time", () => {
  const h = inNetflix();
  const others = Array.from({ length: 40 }, (_, index) => String(3202000000001 + index));
  others.forEach((id) => h.statuses.set(id, { running: false, visible: false }));
  h.control("/apps?ids=" + [NETFLIX, YOUTUBE, PRIME, DISNEY, ...others].join(","));
  h.setAnswerTime(200);
  h.advance(30000);
  h.show();
  h.advance(4500);
  assert.equal(h.launches.length, 2, "Home does not wait out the time a loading app would get");
});

test("Home returns on a TV that does not know the launcher or always calls it visible", () => {
  for (const answer of [undefined, { running: true, visible: true }]) {
    const h = harness({ capability: false, platform: "10.0", inputs: {}, misreportsLauncher: true });
    if (answer) h.statuses.set(SELF, answer);
    else h.statuses.delete(SELF);
    h.statuses.set(NETFLIX, { running: false, visible: false });
    h.api.onStart();
    h.advance(3500);
    h.control("/apps?ids=" + NETFLIX);
    h.control("/shown");
    h.advance(60000);
    assert.equal(h.launches.length, 1, "nothing covers the launcher");
    for (const count of [2, 3]) {
      h.control("/watch?id=" + NETFLIX);
      h.control("/hidden");
      h.statuses.set(NETFLIX, { running: true, visible: true });
      h.advance(60000);
      assert.equal(h.launches.length, count - 1, "Netflix stays on screen");
      h.statuses.set(NETFLIX, { running: true, visible: false });
      for (let ms = 0; ms < 7000 && h.launches.length < count; ms += 250) h.advance(250);
      h.control("/home");
      h.advance(20000);
      assert.equal(h.launches.length, count);
    }
  }
});

test("a TV that always calls the launcher hidden does not make it reopen for ever", () => {
  const h = harness({ capability: false, platform: "10.0", inputs: {}, misreportsLauncher: true });
  h.api.onStart();
  h.advance(3000);
  h.control("/shown");
  h.advance(600000);
  assert.ok(h.launches.length <= 2, `opened ${h.launches.length} times while it was on screen`);
  const before = h.launches.length;
  h.control("/hidden");
  h.advance(1500);
  h.control("/home");
  h.advance(60000);
  assert.equal(h.launches.length, before + 1, "Home on the launcher returns");
  assert.ok(h.state().guard.history.some((item) => /is misreported/.test(item.detail)));
});

// As measured on a 2026 U8000H: for a quarter of a minute after standby an answer takes a second or more, and
// the inputs take over two. The TV plays its last channel until the launcher is back.
function asleep(options = {}) {
  const h = tizen10({ inputs: { 1: { name: PS5, on: false } }, ...options });
  h.control("/apps?ids=" + [...SLOW_APPS, NETFLIX, YOUTUBE].join(","));
  if (options.lastInput) h.control("/leave?input=" + options.lastInput);
  h.control("/home");
  if (options.inMemory) h.statuses.set(NETFLIX, { running: true, visible: false });
  h.advance(30000);
  h.show();
  h.setPowerState("standby");
  h.advance(5000);
  assert.equal(h.launches.length, 1, "nothing opens while the TV is off");
  h.requests.length = 0;
  h.suspend(8 * 3600000);
  h.setPowerState("on");
  h.setAnswerTime(1200);
  h.setInputTime(2200, true);
  return h;
}
const SLOW_APPS = Array.from({ length: 30 }, (_, index) => String(3202000000001 + index));

test("the launcher opens as soon as the TV is on and no console is, also on a TV that is slow to wake up", () => {
  for (const { inMemory, starting, silent, blocks } of [
    { blocks: true },
    { blocks: false },
    { blocks: true, inMemory: true },
    { blocks: true, starting: true }, // Samsung starts apps of its own in the background
    { blocks: false, silent: true },
  ]) {
    const h = asleep({ inMemory });
    h.setInputTime(2200, blocks);
    if (starting) h.statuses.set(YOUTUBE, { running: true, visible: false });
    if (silent) h.hold(NETFLIX);
    const wokeAt = h.now();
    h.advance(12000);
    assert.equal(h.launches.length, 2);
    const took = h.launches[1].at - wokeAt;
    assert.ok(took <= (blocks ? 2600 : 1800), `${took} ms, ${JSON.stringify({ inMemory, starting, silent, blocks })}`);
    const asked = h.requests.filter((item) => item.options.path.includes("/32020000000"));
    assert.equal(asked.filter((item) => item.replied).length, 0, "apps that cannot open by themselves can wait");
  }
});

test("the log says when something held up the helper while the TV woke up", () => {
  const held = (h) => h.state().guard.history.filter(({ detail }) => /held up for/.test(detail));
  const h = asleep();
  h.advance(5000);
  assert.equal(held(h).length, 0, "nothing reads the inputs yet, which takes 2.2 seconds here");
  h.suspend(2500);
  h.advance(1000);
  assert.equal(held(h).length, 1);
  assert.match(held(h)[0].detail, /held up for 2[5-8]\d\d ms/);
  h.advance(60000);
  const count = held(h).length;
  h.suspend(2500);
  h.advance(1000);
  assert.equal(held(h).length, count, "only while the TV wakes up");
});

test("a question about the power that gets no answer just after standby is asked again", () => {
  const h = asleep();
  h.setInputTime(100, false);
  h.setAnswerTime(0);
  h.holdPath("/api/v2/");
  const wokeAt = h.now();
  h.advance(1000);
  assert.equal(h.launches.length, 1);
  h.releasePath("/api/v2/");
  h.advance(1500);
  assert.equal(h.launches.length, 2);
  assert.ok(h.launches[1].at - wokeAt < 2000);
  const { history } = h.state().guard;
  assert.ok(history.some(({ detail }) => /the TV says it is on, question 2 took/.test(detail)));
});

test("the TV's own screen coming up over the launcher just after switch-on is answered at once", () => {
  const h = asleep();
  h.advance(4000);
  assert.equal(h.launches.length, 2);
  h.control("/home");
  h.advance(1000);
  h.requests.length = 0;
  h.setAnswerTime(400);
  h.setInputTime(300, false);
  const coveredAt = h.now();
  h.show();
  h.control("/hidden");
  h.advance(3500);
  assert.equal(h.launches.length, 3);
  assert.ok(h.launches[2].at - coveredAt < 3000, `${h.launches[2].at - coveredAt} ms`);
  const asked = h.requests.filter((item) => item.options.path.includes("/32020000000"));
  assert.equal(asked.length, 0, "a TV that is still waking up is asked little");
});

test("an app opened with its button right after switch-on is not covered while it loads", () => {
  const h = asleep();
  h.advance(4000);
  h.control("/home");
  h.setAnswerTime(300);
  h.setInputTime(300, false);
  h.advance(1000);
  h.show();
  h.control("/hidden");
  h.statuses.set(NETFLIX, { running: true, visible: false });
  h.advance(3500);
  assert.equal(h.launches.length, 2, "it is still loading");
  h.show(NETFLIX);
  h.advance(60000);
  assert.equal(h.launches.length, 2);
  assert.equal(h.state().watched, NETFLIX);
});

test("the launcher is not opened again while the TV is still opening it", () => {
  const h = asleep({ launchMs: 6000, launchReplies: true });
  h.advance(8000);
  assert.equal(h.launches.length, 2, "a second opening could cover an app that somebody opened meanwhile");
  h.advance(60000);
  assert.equal(h.launches.length, 2);
  assert.equal(h.statuses.get(SELF).visible, true);
});

test("the launcher page hears how long a console may still turn out to have switched the TV on", () => {
  const h = asleep();
  assert.equal(h.control("/home").awaitConsoleMs, null);
  const woken = asleep();
  woken.advance(5000);
  const { awaitConsoleMs } = woken.control("/home");
  assert.ok(awaitConsoleMs > 25000 && awaitConsoleMs < 30000, String(awaitConsoleMs));
  woken.control("/watch?id=" + NETFLIX);
  assert.equal(woken.control("/home").awaitConsoleMs, null, "somebody is using the launcher");
  const later = asleep();
  later.advance(33000);
  assert.equal(later.control("/home").awaitConsoleMs, null);
});

test("on a TV that an app button does switch on, the app keeps the screen or gets it back", () => {
  const early = asleep();
  early.advance(1000);
  early.show(NETFLIX);
  early.advance(60000);
  assert.equal(early.launches.length, 1);
  assert.equal(early.state().watched, NETFLIX);

  const late = asleep({ inMemory: true });
  late.advance(4000);
  assert.equal(late.launches.length, 2);
  late.show(NETFLIX);
  late.advance(60000);
  assert.equal(late.launches.length, 2);
  assert.equal(late.state().watched, NETFLIX);

  const covered = asleep({ launchMs: 1500, storeIds: { "org.tizen.netflix-app": NETFLIX } });
  covered.setAnswerTime(100);
  covered.advance(1000);
  assert.equal(covered.launches.length, 2);
  covered.show(NETFLIX);
  covered.advance(6000);
  assert.deepEqual(
    covered.launches.slice(1).map(({ id }) => id),
    [SELF, "org.tizen.netflix-app"],
  );
  assert.equal(covered.state().watched, NETFLIX);
});

const INPUT_TIMES = [
  [2200, true],
  [2200, false],
  [0, false],
];

// Seen on a U8000H from 2026: a PlayStation 5 switched it on, and it stayed on its empty antenna input.
test("a console that wakes the TV gets the screen through the launcher, once", () => {
  for (const [ms, blocks] of INPUT_TIMES) {
    const h = asleep();
    h.setInputTime(ms, blocks);
    h.setInput(1, PS5, true);
    h.advance(10000);
    assert.equal(h.launches.length, 2, `${ms} ms, blocking: ${blocks}`);
    const told = h.control("/home");
    assert.ok(told.awaitConsoleMs > 15000, "the launcher page then puts the console on screen");
    assert.equal(told.consoleDelayMs, 0);
    h.control("/leave?input=HDMI:1");
    h.show();
    h.advance(600000);
    assert.equal(h.launches.length, 2, "and nothing covers it");
    assert.equal(h.state().input.key, "HDMI:1");
    h.setAnswerTime(20);
    h.setInputTime(0);
    h.setInput(1, PS5, false);
    h.advance(15000);
    assert.equal(h.launches.length, 3, "until it is switched off");
  }
});

test("a helper that the TV restarts right after switch-on still has the console put on screen", () => {
  const stored = new Map();
  const before = asleep({ stored, bootedAt: 990000 });
  before.setInput(1, PS5, true);
  before.advance(3500);
  assert.equal(before.launches.length, 2);
  const [key, value] = [...stored].find((entry) => entry[1].includes("consoleUntil"));
  const saved = JSON.parse(value);
  assert.ok(saved.consoleUntil > before.now() + 20000);
  stored.set(key, JSON.stringify({ ...saved, consoleUntil: 1020000 })); // the next process starts at 1000000
  const inputs = { 1: { name: PS5, on: true } };
  const h = harness({ capability: false, platform: "10.0", inputs, stored, bootedAt: 990000 });
  h.statuses.set(NETFLIX, { running: false, visible: false });
  h.statuses.set(SELF, { running: false, visible: false }); // the TV ended the launcher's page too
  h.api.onStart();
  h.advance(9000);
  assert.equal(h.launches.length, 1);
  const { awaitConsoleMs, consoleOn } = h.control("/home");
  assert.ok(awaitConsoleMs > 5000 && awaitConsoleMs < 12000, String(awaitConsoleMs));
  assert.equal(consoleOn, "HDMI:1");
});

test("a helper that the TV restarts before it could read the inputs does not take a device for one that came on", () => {
  const stored = new Map();
  const inputs = { 2: { name: "Cable box", on: true } };
  const before = asleep({ stored, bootedAt: 990000, inputs });
  before.advance(3500);
  assert.equal(before.launches.length, 2);
  assert.match([...stored.values()].join(), /"inputsOn":null/);
  const h = harness({ capability: false, platform: "10.0", inputs, stored, bootedAt: 990000 });
  h.statuses.set(NETFLIX, { running: false, visible: false });
  h.statuses.set(SELF, { running: false, visible: false });
  h.api.onStart();
  h.advance(60000);
  assert.equal(h.launches.length, 1, "the launcher is back");
  assert.equal(h.state().input, null);
});

test("slow inputs do not hold up the launcher, whatever was on screen before", () => {
  for (const lastInput of ["HDMI:1", "TV", undefined]) {
    const h = asleep({ lastInput });
    h.setInputTime(2800, true);
    const wokeAt = h.now();
    h.advance(12000);
    assert.equal(h.launches.length, 2);
    const took = h.launches[1].at - wokeAt;
    assert.ok(took >= 1000 && took <= 1800, `${lastInput}: ${took} ms`);
  }
});

test("a console that takes the screen from the launcher keeps it, except for the TV's own start screen", () => {
  const h = asleep();
  h.advance(4000);
  assert.equal(h.launches.length, 2);
  h.control("/home");
  h.setAnswerTime(20);
  h.setInputTime(0);
  h.advance(20000);
  h.setInput(1, PS5, true); // its button was pressed, and the TV switches to it by itself
  h.advance(2000);
  h.show();
  h.control("/hidden");
  h.advance(600000);
  assert.equal(h.launches.length, 2);
  assert.equal(h.state().input.key, "HDMI:1");

  const early = asleep();
  early.setInputTime(0);
  early.setInput(1, PS5, true);
  early.advance(4000);
  assert.equal(early.launches.length, 2);
  early.control("/home");
  early.setAnswerTime(20);
  early.advance(1000);
  early.show();
  early.control("/hidden");
  early.advance(5000);
  assert.equal(early.launches.length, 3, "nobody knows whether that is the console or the antenna");
  const { awaitConsoleMs } = early.control("/home");
  assert.ok(awaitConsoleMs > 10000, "the launcher page puts the console on screen again");
});

test("the launcher page is not sent to a console that was only on before the TV was switched off", () => {
  const h = tizen10({ inputs: { 1: { name: PS5, on: true } } });
  h.advance(20000);
  assert.equal(h.control("/home").consoleOn, "HDMI:1");
  h.show();
  h.setPowerState("standby");
  h.setInput(1, PS5, false);
  h.advance(60000);
  h.setInputTime(2000);
  h.setPowerState("on");
  h.advance(1000);
  assert.equal(h.launches.length, 2);
  assert.equal(h.control("/home").consoleOn, null, "nobody knows yet");
  h.advance(3000);
  assert.equal(h.control("/home").consoleOn, null, "it is off");
});

test("the TV waking up for itself opens nothing until somebody switches it on", () => {
  const h = asleep();
  h.setPowerState("standby");
  h.advance(600000);
  assert.equal(h.launches.length, 1);
  h.setAnswerTime(0);
  h.setInputTime(0);
  h.setPowerState("on");
  h.advance(8000);
  assert.equal(h.launches.length, 2);
});

test("a helper that the TV restarted in standby still knows which apps were in memory", () => {
  const stored = new Map();
  const before = tizen10({ stored, bootedAt: 990000 });
  before.statuses.set(NETFLIX, { running: true, visible: false });
  before.advance(30000);
  before.show();
  before.setPowerState("standby");
  before.advance(10000);
  const h = harness({ capability: false, platform: "10.0", inputs: {}, stored, bootedAt: 990000 });
  h.statuses.set(NETFLIX, { running: true, visible: false });
  h.statuses.set(YOUTUBE, { running: false, visible: false });
  h.api.onStart();
  h.advance(6000);
  assert.equal(h.launches.length, 1, "Netflix is not mistaken for an app that is starting");
});

// A Tizen 10 TV starts the helper up to a minute after a power-on, and people do not wait for that.
function poweredOn(options = {}) {
  const stored = new Map();
  const apps = [NETFLIX, YOUTUBE, ...SLOW_APPS];
  if (!options.neverOpened) {
    const before = tizen10({ stored, bootedAt: 500000 });
    before.control("/apps?ids=" + apps.join(","));
    before.advance(20000);
  }
  const h = harness({
    capability: false,
    platform: "10.0",
    inputs: { 1: { name: PS5, on: false } },
    stored,
    bootedAt: 940000,
    ...options,
  });
  apps.forEach((id) => h.statuses.set(id, { running: false, visible: false }));
  h.statuses.set(SELF, { running: false, visible: false });
  h.setAnswerTime(1200);
  return h;
}

test("after a power-on the launcher opens once, also while it takes its time to start", () => {
  const h = poweredOn();
  h.api.onStart();
  h.advance(12000);
  assert.equal(h.launches.length, 1);
  h.advance(4000);
  assert.equal(h.launches.length, 1, "it is still starting");
  h.show(SELF);
  h.control("/home");
  h.advance(60000);
  assert.equal(h.launches.length, 1);
  h.setAnswerTime(20);
  h.show();
  h.advance(3000);
  assert.equal(h.launches.length, 2, "Home on the launcher returns as usual");
});

test("a launcher opened by hand after a power-on is not opened again", () => {
  const h = poweredOn();
  h.show(SELF);
  h.api.onStart();
  h.control("/home");
  h.advance(60000);
  assert.equal(h.launches.length, 0);
});

test("any app opened before the helper started keeps the screen, and Home in it returns", () => {
  for (const id of [NETFLIX, SLOW_APPS[29]]) {
    const h = poweredOn();
    h.show(id);
    h.api.onStart();
    h.advance(60000);
    assert.equal(h.launches.length, 0, id);
    assert.equal(h.state().watched, id);
    h.setAnswerTime(20);
    h.show();
    h.advance(8000);
    assert.equal(h.launches.length, 1);
  }
});

test("an app that is still loading as the helper starts keeps the screen", () => {
  const h = poweredOn();
  h.api.onStart();
  h.advance(2000);
  h.statuses.set(NETFLIX, { running: true, visible: false });
  h.advance(5000);
  h.show(NETFLIX);
  h.advance(60000);
  assert.equal(h.launches.length, 0);
  assert.equal(h.state().watched, NETFLIX);
});

test("a console that switched the TV on gets the screen through the launcher after a power-on", () => {
  const h = poweredOn({ inputs: { 1: { name: PS5, on: true } } });
  h.setInputTime(2200, true);
  h.api.onStart();
  h.advance(16000);
  assert.equal(h.launches.length, 1);
  h.show(SELF);
  assert.ok(h.control("/home").awaitConsoleMs > 15000);
  h.control("/leave?input=HDMI:1");
  h.show();
  h.advance(60000);
  assert.equal(h.launches.length, 1);
  assert.equal(h.state().input.key, "HDMI:1");
});

test("apps with a button on the remote are recognized after a power-on without a saved app list", () => {
  const h = poweredOn({ neverOpened: true });
  h.show(NETFLIX);
  h.api.onStart();
  h.advance(60000);
  assert.equal(h.launches.length, 0);
  assert.equal(h.state().watched, NETFLIX);
});

test("a Tizen 10 TV that answers late after a power-on is waited for before anything opens", () => {
  const h = poweredOn({ capability: "http-error" });
  h.show(NETFLIX);
  h.api.onStart();
  h.advance(28000);
  assert.equal(h.launches.length, 0);
  h.setCapability(false);
  h.advance(60000);
  assert.equal(h.launches.length, 0);
  assert.equal(h.state().watched, NETFLIX);

  const silent = poweredOn({ capability: "http-error" });
  silent.api.onStart();
  silent.advance(60000);
  assert.equal(silent.launches.length, 1, "it cannot wait for ever");
});

test("a Tizen 10 Frame still needs its Art Mode replies after a power-on", () => {
  const h = poweredOn({ capability: "http-error" });
  h.api.onStart();
  h.advance(5000);
  h.setCapability(true);
  h.advance(6000);
  h.setArt("off");
  h.setAnswerTime(20);
  h.advance(4500);
  assert.equal(h.launches.length, 0, "no launch without a fresh reply");
  assert.equal(h.artReplies.length, 1);
});

test("an app opened while the launcher is on its way gets the screen back", () => {
  const storeIds = { "org.tizen.netflix-app": NETFLIX };
  const h = tizen10({ launchMs: 1000, storeIds });
  h.statuses.set(NETFLIX, { running: true, visible: false });
  h.control("/watch?id=" + YOUTUBE);
  h.show(YOUTUBE);
  h.advance(20000);
  h.show();
  while (h.launches.length === 1) h.advance(100);
  h.advance(300);
  h.show(NETFLIX); // its button, just before the launcher appears
  h.advance(800);
  h.control("/home");
  h.advance(5000);
  assert.deepEqual(
    h.launches.slice(1).map((item) => item.id),
    [SELF, "org.tizen.netflix-app"],
  );
  assert.equal(h.state().watched, NETFLIX);
  h.advance(60000);
  assert.equal(h.launches.length, 3, "and it stays there");

  const usual = tizen10({ launchMs: 1000, storeIds });
  usual.control("/watch?id=" + NETFLIX);
  usual.show(NETFLIX);
  usual.advance(20000);
  usual.show();
  usual.advance(30000);
  assert.deepEqual(
    usual.launches.slice(1).map((item) => item.id),
    [SELF],
    "Home alone never opens an app",
  );
});

// A page that was closed behind an app. It needed 11.6 seconds on a real U8000H after three hours in that app.
const homeFromNetflix = (options) => {
  const h = inNetflix({ pageStart: { shownMs: 11000 }, ...options });
  assert.equal(h.statuses.get(SELF).running, false);
  h.show();
  while (h.launches.length === 1) h.advance(100);
  return h;
};

test("a launcher that has to start anew is opened once, and the TV is asked little meanwhile", () => {
  const h = homeFromNetflix();
  h.advance(5000);
  const { length } = h.requests;
  h.advance(5000);
  assert.ok(h.requests.length - length <= 60, `${h.requests.length - length} questions in 5 seconds`);
  assert.equal(h.statuses.get(SELF).visible, false);
  h.advance(60000);
  assert.equal(h.launches.length, 2, "a second opening makes the page load from the beginning");
  assert.equal(h.statuses.get(SELF).visible, true);
});

test("a launcher that the TV has not started, or that something else covers, is opened again", () => {
  const dropped = homeFromNetflix({ pageStart: { shownMs: 3600000 } });
  dropped.statuses.set(SELF, { running: false, visible: false });
  dropped.advance(3500);
  assert.equal(dropped.launches.length, 2);
  dropped.advance(2000);
  assert.equal(dropped.launches.length, 3);

  const covered = homeFromNetflix({ pageStart: { shownMs: 3600000 } });
  covered.advance(3000);
  covered.control("/hidden"); // so it has loaded
  covered.advance(2500);
  assert.equal(covered.launches.length, 3);

  const stuck = homeFromNetflix({ pageStart: { shownMs: 3600000 } });
  stuck.advance(14000);
  assert.equal(stuck.launches.length, 2);
  stuck.advance(3000);
  assert.equal(stuck.launches.length, 3);
});

test("an app opened with its button while the launcher starts anew keeps the screen", () => {
  const storeIds = { "9Ur5IzDKqV.TizenYouTube": YOUTUBE };
  const h = homeFromNetflix({ storeIds });
  const { length } = h.closings;
  h.advance(3000);
  h.show(YOUTUBE);
  h.advance(60000);
  assert.equal(h.closings.length, length + 1, "the launcher would cover it");
  assert.equal(h.launches.length, 2);
  assert.equal(h.statuses.get(YOUTUBE).visible, true);

  const leaves = homeFromNetflix({ storeIds });
  leaves.advance(3000);
  leaves.show(YOUTUBE);
  leaves.advance(6000);
  leaves.show();
  leaves.advance(5000);
  assert.deepEqual([leaves.launches.length, leaves.launches.at(-1).id], [3, SELF], "Home in it opens the launcher");

  const slow = homeFromNetflix({ storeIds, pageStart: { acceptedMs: 5000, shownMs: 11000 } });
  slow.advance(1000);
  slow.show(YOUTUBE);
  slow.advance(3500);
  assert.equal(slow.closings.length, length, "there is nothing to close yet");
  slow.advance(1000);
  assert.equal(slow.closings.length, length + 1);
  slow.advance(60000);
  assert.equal(slow.launches.length, 2);
});

test("an app opened while the launcher starts anew gets the screen back when the TV shows something else", () => {
  const storeIds = { "9Ur5IzDKqV.TizenYouTube": YOUTUBE };
  let keepsOpen = false;
  const anyway = homeFromNetflix({ storeIds, keepsOpen: () => keepsOpen });
  keepsOpen = true;
  anyway.show(YOUTUBE);
  anyway.advance(10000);
  assert.equal(anyway.launches.length, 2);
  anyway.advance(60000);
  assert.deepEqual(
    anyway.launches.slice(2).map(({ id }) => id),
    ["9Ur5IzDKqV.TizenYouTube"],
    "the launcher came up although the TV was asked to close it",
  );

  const late = homeFromNetflix({ storeIds });
  const { length } = late.closings;
  late.show(YOUTUBE);
  while (late.closings.length === length) late.advance(50);
  late.show(); // the launcher had just come up, and nothing is left when it closes
  late.advance(60000);
  assert.deepEqual(
    late.launches.slice(2).map(({ id }) => id),
    ["9Ur5IzDKqV.TizenYouTube"],
  );
});

test("Home does not wait for apps that cannot open by themselves", () => {
  const h = tizen10();
  h.control("/apps?ids=" + [NETFLIX, YOUTUBE, ...SLOW_APPS].join(","));
  h.advance(20000);
  h.control("/watch?id=" + NETFLIX);
  h.show(NETFLIX);
  h.advance(20000);
  h.setAnswerTime(400);
  h.show();
  const pressedAt = h.now();
  h.advance(10000);
  assert.equal(h.launches.length, 2);
  assert.ok(h.launches[1].at - pressedAt <= 3500, `${h.launches[1].at - pressedAt} ms`);
});

test("the log shows when the TV can list its inputs again", () => {
  const { createTvLog } = serviceModules["./createTvLog"];
  const facts = [];
  const log = createTvLog(
    (fact) => facts.push(fact.detail),
    () => 0,
  );
  const off = [{ console: true, key: "HDMI:1", name: PS5, on: false }];
  log.inputs(off);
  log.inputs(off);
  log.inputs(null);
  log.inputs(null);
  log.inputs(off);
  assert.deepEqual(facts, [
    "HDMI:1 PlayStation 5 is off",
    "inputs cannot be read by the helper",
    "HDMI:1 PlayStation 5 is off",
  ]);
});

test("a lost message from the launcher page changes nothing on a TV that reports correctly", () => {
  const h = tizen10();
  h.control("/shown");
  h.advance(20000);
  h.show(); // Samsung Home, but the page was stopped before it could say so
  h.advance(3000);
  assert.equal(h.launches.length, 2);
});

test("the launcher page tells the helper about a console where the TV does not", () => {
  const report = (on) =>
    "/inputs?list=" + encodeURIComponent(JSON.stringify([{ type: "HDMI", number: 1, editName: PS5, on }]));
  for (const told of [true, false]) {
    const h = harness({ capability: false, platform: "10.0" });
    h.api.onStart();
    h.advance(4000);
    h.control("/home");
    if (told) h.control(report(false));
    h.advance(20000);
    if (told) h.control(report(true));
    h.advance(8000);
    h.show(); // the console switches the TV to its own input
    h.advance(20000);
    assert.equal(h.launches.length, told ? 1 : 2);
    const check = h.control("/check");
    assert.equal(check.inputs_readable, false);
    assert.deepEqual(check.inputs, told ? [{ key: "HDMI:1", name: PS5, console: true, on: true }] : null);
  }
  const h = tizen10({ inputs: { 1: { name: PS5, on: false } } });
  h.control(report(true));
  assert.equal(h.control("/check").inputs[0].on, false, "the TV's own answer wins");
  for (const list of ["", "nonsense", "{}", "[null]", "x".repeat(5000)]) h.control("/inputs?list=" + list);
  h.control("/inputs");
});

test("the TV check tells the common failures apart", () => {
  const lines = (h) => h.control("/check").history.map((item) => item.detail);
  const refused = harness({
    capability: false,
    platform: "10.0",
    launchError: { name: "SecurityError", message: "Denied" },
  });
  refused.api.onStart();
  refused.advance(5000);
  assert.ok(lines(refused).includes("the TV refused to open the launcher: Denied"));

  const blind = harness({ capability: false, platform: "10.0" });
  blind.api.onStart();
  blind.advance(25000);
  assert.equal(lines(blind).filter((line) => line === "inputs cannot be read by the helper").length, 1);

  const h = inNetflix({ inputs: { 1: { name: PS5, on: false } } });
  h.show();
  h.advance(5000);
  h.control("/home");
  const story = lines(h);
  for (const line of [
    `opened ${NETFLIX}`,
    `${NETFLIX} is on screen`,
    `${NETFLIX} is running, not on screen`,
    `home pressed in ${NETFLIX}`,
    `${SELF} is on screen`,
    "HDMI:1 PlayStation 5 is off",
    "launcher came to the front",
  ])
    assert.ok(story.includes(line), line);
  const check = h.control("/check");
  assert.equal(check.platform, 10);
  assert.equal(check.answers.missing, 0);
  assert.deepEqual(
    check.samsung_home.map((item) => item.state),
    ["unknown", "unknown"],
  );
  h.statuses.set(NETFLIX, "error");
  h.control("/watch?id=" + NETFLIX);
  h.show();
  h.advance(3000);
  assert.ok(lines(h).includes(`${NETFLIX} gets no answer from the TV`));
});

test("everything the helper logs survives the filter of a log report", () => {
  let saved = "[]";
  const h = inNetflix({
    inputs: { 1: { name: PS5, on: false } },
    diagnosticsStorage: { load: (done) => done(null, saved), save: (value, done) => ((saved = value), done()) },
  });
  h.show();
  h.statuses.set(PRIME, { running: true, visible: false });
  h.advance(1000);
  h.show(PRIME);
  h.advance(5000);
  h.setInput(1, PS5, true);
  h.show();
  h.advance(5000);
  h.setInput(1, PS5, false);
  h.advance(20000);
  h.suspend(3600000);
  h.show();
  h.advance(4000);
  h.suspend(2500); // something holds up the helper
  h.advance(16000);
  h.control("/leave?input=HDMI:1&on=1");
  h.show();
  h.setInput(1, PS5, false);
  h.advance(9000);
  h.setInput(1, PS5, true);
  h.advance(6000);
  h.advance(120000);
  h.control("/companion?role=spare&ms=5000");
  h.advance(16000);
  let report;
  h.servers[0].handler(
    { method: "GET", url: "/diagnostics/logs", headers: { "x-aerotizen-diagnostics": "1" } },
    { writeHead() {}, end: (value) => (report = JSON.parse(value)) },
  );
  const { records } = report;
  assert.ok(records.length > 25, `${records.length} records`);
  assert.deepEqual(
    records.filter((item) => item.event === "diagnostic.unknown"),
    [],
  );
  for (const { data, event } of records) {
    assert.ok(!Object.values(data).includes(null), `${event} lost a value: ${JSON.stringify(data)}`);
    assert.notEqual(data.reason, "detail_omitted", `${event} lost its reason`);
  }
  assert.doesNotMatch(JSON.stringify(records), /PlayStation|3201907018807|3201910019365/, "names stay on the TV");
  const has = (event, wanted) =>
    assert.ok(
      records.some(
        (item) => item.event === event && Object.entries(wanted).every(([key, value]) => item.data[key] === value),
      ),
      event + " " + JSON.stringify(wanted),
    );
  has("app.visibility", { status: "confirmed", reason: "on" });
  has("app.visibility", { action: "leave", app_id: SELF, status: "confirmed", code: 200 });
  has("app.visibility", { status: "unconfirmed", app_id: SELF });
  has("app.visibility", { status: "unavailable", app_id: SAMSUNG_HOME, action: "samsung_home", line: 1 });
  has("watcher.capability", { action: "hdmi", line: 1, reason: "on", status: "confirmed" });
  has("watcher.checking", { action: "watch" });
  has("handoff.accepted", { action: "hdmi", line: 1 });
  has("watcher.unwatched", { action: "hdmi", line: 1, reason: "off" });
  has("watcher.launch", { reason: "off" });
  has("watcher.launch", { reason: "on" });
  has("watcher.capability", { action: "status", reason: "on", code: 3600 });
  has("app.launch_accepted", { app_id: SELF });
  has("watcher.checking", { action: "status", status: "failed" });
  has("watcher.checking", { action: "hdmi", status: "failed", line: 1 });
  has("service.start", { mode: "watcher" });
  has("service.launch_requested", { mode: "hold", code: 1 });
  has("service.launch_accepted", { mode: "hold" });
  has("service.ready", { mode: "hold", code: 5 });
  has("service.unavailable", { mode: "hold" });
});

test("what happened before the TV restarted the service stays on the TV check page", () => {
  const { after: h } = restarted((before) => {
    before.control("/watch?id=AppA");
    before.statuses.set(SELF, { running: true, visible: false });
    before.statuses.set("AppA", { running: true, visible: true });
    before.advance(4000);
  });
  h.statuses.set("AppA", { running: true, visible: true });
  h.api.onStart();
  h.advance(4000);
  const details = h.control("/check").history.map((item) => item.detail);
  assert.equal(details.filter((line) => line === "opened AppA").length, 1);
  assert.ok(details.some((line) => /^main helper started/.test(line)));
  assert.ok(details.indexOf("opened AppA") < details.lastIndexOf("main helper carried on with AppA"));
});

test("an answer that keeps flipping does not push everything else out of the log", () => {
  const { createTvLog } = serviceModules["./createTvLog"];
  let clock = 0;
  const facts = [];
  const log = createTvLog(
    (fact) => facts.push(fact.detail),
    () => clock,
  );
  for (let i = 0; i < 1000; i += 1) {
    clock += 50;
    log.app(NETFLIX, { running: true, visible: i % 2 === 0 }, false, 5, true);
  }
  assert.equal(facts.length, 40);
  clock += 61000;
  log.app(NETFLIX, null, true, 5, true);
  assert.equal(facts.length, 41, "it goes on after a minute");
  log.app("Other", { running: true, visible: false }, false, 5, false);
  assert.equal(facts.length, 41, "of other apps only the one on screen matters");
  assert.deepEqual(log.stats(), { answered: 1002, average_ms: 5, missing: 0, slowest_ms: 5 });
});

const INVENTORY_IDS = ["inv.a", "inv.b", "inv.c", "inv.d", "inv.e", "inv.f", "inv.g", "inv.h"];
function inventoryRequests(h) {
  return h.requests.filter((item) => INVENTORY_IDS.some((id) => item.options.path.endsWith("/" + id)));
}
function inFlight(h) {
  return inventoryRequests(h).filter((item) => !item.replied && !item.destroyed);
}
function registerInventory(h) {
  INVENTORY_IDS.forEach((id) => h.statuses.set(id, { running: false, visible: false }));
  h.control("/apps?ids=" + INVENTORY_IDS.join(","));
}
function answerInFlight(h) {
  inFlight(h).forEach((item) => h.respond(item));
  h.advance(0);
}
function guardKinds(h) {
  return h.state().guard.history.map((item) => item.kind);
}

test("Home returns when eight apps each answer in 1.1 s, which is slower than the 2 s status watchdog", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(3000);
  registerInventory(h);
  h.advance(3000);
  assert.equal(h.launches.length, 1);
  INVENTORY_IDS.forEach((id) => h.hold(id));
  h.statuses.set(SELF, { running: true, visible: false });
  for (let i = 0; i < 100 && !inFlight(h).length; i += 1) h.advance(50);
  assert.equal(inFlight(h).length, 4, "the first batch of four is out");
  h.advance(1100);
  answerInFlight(h);
  assert.equal(inFlight(h).length, 4, "the second batch follows the replies");
  h.advance(1100);
  answerInFlight(h);
  assert.equal(h.launches.length, 2, "2.2 s of inventory still finishes in time to return Home");
  const kinds = guardKinds(h);
  assert.ok(!kinds.includes("scan-timeout"));
  assert.ok(!kinds.includes("slow-scan"));
});

test("a Frame relaunch waits for a slow but complete inventory and is blocked by an incomplete one", () => {
  for (const stuck of [false, true]) {
    const h = ready();
    registerInventory(h);
    candidate(h);
    INVENTORY_IDS.forEach((id) => h.hold(id));
    h.answerArt("off");
    h.advance(0);
    assert.equal(inFlight(h).length, 4, "the guard recheck asks four apps at a time");
    h.advance(1100);
    answerInFlight(h);
    assert.equal(inFlight(h).length, 4);
    h.advance(1100);
    if (!stuck) {
      answerInFlight(h);
      assert.equal(h.artReplies.length, 1, "a complete inventory reaches the final Art read");
      h.answerArt("off");
      h.advance(0);
      assert.equal(h.launches.length, 1);
      continue;
    }
    const [unanswered, ...others] = inFlight(h);
    others.forEach((item) => h.respond(item));
    h.advance(0);
    assert.equal(inFlight(h).length, 1, "one app never answers");
    h.advance(900);
    assert.ok(unanswered.destroyed, "the deadline destroys the unanswered request");
    h.advance(10000);
    assert.equal(h.launches.length, 0, "an incomplete inventory blocks the Frame relaunch");
    const history = h.state().guard.history;
    assert.ok(history.some((item) => item.kind === "scan-timeout" && /timed out after 3000 ms/.test(item.detail)));
    assert.ok(history.some((item) => item.detail === "app inventory unavailable"));
  }
});

test("a Frame relaunch finishes when each reply is within its own timeout but the whole recheck takes over 6 s", () => {
  // Art off, eight inactive apps replying in 1.2 s (two batches), two fresh Art replies in 1.9 s.
  const h = ready();
  registerInventory(h);
  candidate(h);
  INVENTORY_IDS.forEach((id) => h.hold(id));
  h.advance(1900);
  h.answerArt("off");
  h.advance(0);
  assert.equal(inFlight(h).length, 4, "the first inventory batch is out");
  h.advance(1200);
  answerInFlight(h);
  assert.equal(inFlight(h).length, 4, "the second inventory batch follows");
  h.advance(1200);
  answerInFlight(h);
  assert.equal(h.artReplies.length, 1, "a complete inventory reaches the final Art read");
  h.advance(1900);
  h.answerArt("off");
  h.advance(0);
  assert.equal(h.launches.length, 1, "6.2 s of slow but valid replies still returns Home");
  assert.ok(!h.state().guard.history.some((item) => item.detail === "guard deadline"));
});

test("a timed-out inventory scan is logged where it happens and stops its requests", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(3000);
  registerInventory(h);
  h.advance(3000);
  INVENTORY_IDS.forEach((id) => h.hold(id));
  h.statuses.set(SELF, { running: true, visible: false });
  for (let i = 0; i < 100 && !inFlight(h).length; i += 1) h.advance(50);
  h.advance(3000);
  const timeouts = h.state().guard.history.filter((item) => item.kind === "scan-timeout");
  assert.equal(timeouts.length, 1);
  assert.match(timeouts[0].detail, /app inventory timed out after 3000 ms, 4 of 8 answered/);
  assert.ok(!guardKinds(h).includes("slow-scan"), "a timed-out scan is not also logged as slow");
  assert.equal(h.launches.length, 2, "a non-Frame TV still returns Home after an incomplete scan");
});

test("a scan is cancelled before busy is released and again when the state changes", () => {
  const h = harness({ capability: false });
  h.api.onStart();
  h.advance(3000);
  registerInventory(h);
  h.advance(3000);
  INVENTORY_IDS.forEach((id) => h.hold(id));
  // The launcher is hidden, the watcher has nothing to follow, and every status request stalls.
  h.statuses.set(SELF, { running: true, visible: false });
  h.statuses.set("slow.watch", { running: true, visible: false });
  let most = 0;
  const started = new Set();
  function sample() {
    const now = inFlight(h);
    now.forEach((item) => started.add(item));
    most = Math.max(most, now.length);
    assert.ok(now.length <= 4, "at most four inventory requests are in flight across both scans");
  }
  for (let i = 0; i < 100 && !inFlight(h).length; i += 1) {
    h.advance(50);
    sample();
  }
  for (let i = 0; i < 100; i += 1) {
    h.advance(100);
    sample();
  }
  assert.equal(most, 4);
  assert.ok(
    h.state().guard.history.filter((item) => item.kind === "scan-timeout").length >= 2,
    "the next poll ran a second scan after the first one timed out",
  );
  assert.ok(
    inventoryRequests(h)
      .filter((item) => !item.replied)
      .every((item) => item.destroyed || inFlight(h).includes(item)),
  );
  // Leave while a scan is open: its queue stops and late replies start nothing new.
  const open = inFlight(h);
  assert.ok(open.length > 0);
  const before = inventoryRequests(h).length;
  h.control("/leave");
  assert.equal(inFlight(h).length, 0, "invalidation destroys the open requests");
  open.forEach((item) => h.respond(item));
  h.advance(10000);
  assert.equal(inventoryRequests(h).length, before, "no inventory request starts after /leave");
});

// Seen on a 2025 Frame (Tizen 10): every other request on a reused socket failed, so the inventory
// was never complete and Home never came back.
test("TV API requests never reuse a connection the TV closes after each reply", () => {
  const h = ready();
  h.control("/apps?ids=AppA,AppB");
  h.advance(10000);
  assert.ok(h.requests.length > 2);
  for (const item of h.requests) {
    assert.equal(item.options.agent, false);
    assert.equal(item.options.headers.Connection, "close");
  }
});

// Seen on a 2025 Frame (Tizen 10): Samsung Home started YouTube in the background on Home.
test("Home from a seen app ignores an app started in the background, not a visible one", () => {
  for (const visible of [false, true]) {
    const h = ready();
    h.statuses.set("AppA", { running: true, visible: true });
    h.statuses.set("Other", { running: false, visible: false });
    h.control("/apps?ids=AppA,Other");
    h.control("/watch?id=AppA");
    h.advance(4500);
    assert.equal(h.state().seen, true);
    h.statuses.set("AppA", { running: true, visible: false });
    h.statuses.set("Other", { running: true, visible });
    h.advance(1800);
    h.answerArt("off");
    h.advance(0);
    if (visible) {
      assert.equal(h.artReplies.length, 0);
      assert.equal(h.state().watched, "Other");
      assert.equal(h.launches.length, 0);
    } else {
      h.answerArt("off");
      h.advance(0);
      assert.equal(h.launches.length, 1);
    }
  }
});

// Seen on a 2025 Frame (Tizen 10): a second instance without the port had no inventory and reopened
// the launcher over every app.
test("an old helper ends itself once the launcher page runs another version", () => {
  const h = tizen10({ version: "3.7.104" });
  assert.equal(h.state().version, "3.7.104");
  for (const path of ["/retire", "/retire?version=3.7.104", "/retire?version=newest", "/home?version=3.7.105"]) {
    assert.equal(h.control(path).retiring, false, path);
  }
  h.advance(5000);
  assert.equal(h.exits.length, 0);
  assert.equal(h.control("/retire?version=3.7.105").retiring, true);
  assert.equal(h.servers[0].closed, undefined, "after the reply");
  h.advance(200);
  assert.equal(h.servers[0].closed, true);
  h.advance(5000);
  assert.equal(h.exits.length, 1);
  assert.match([...h.stored.values()].join(), /makes room for it/);
});

test("a spare copy from before an update does not take over", () => {
  let inUse = true;
  const h = harness({ capability: false, platform: "10.0", version: "3.7.104", portInUse: () => inUse });
  h.api.onStart();
  h.advance(30000);
  assert.equal(h.exits.length, 0);
  h.install("3.7.105");
  h.advance(3000);
  inUse = false;
  h.advance(5000);
  assert.equal(h.exits.length, 1);
  assert.equal(h.launches.length, 0);

  const alone = harness({ capability: false, platform: "10.0", version: "3.7.104" });
  alone.api.onStart();
  alone.install("3.7.105");
  alone.advance(60000);
  assert.equal(alone.exits.length, 0, "the only copy waits for the new launcher page");
});

test("a second service instance that cannot own the port never watches", () => {
  const h = ready({ portInUse: true });
  h.control("/apps?ids=AppA");
  h.advance(30000);
  assert.equal(h.launches.length, 0);
  assert.equal(h.artReplies.length, 0);
  assert.equal(h.state().heartbeats, 0);
  assert.equal(h.requests.length, 0, "a duplicate never polls the TV");
});

const SPARE = "DclHome001.Spare";
const hello = (h, seconds, role = "spare") => {
  for (let i = 0; i < seconds; i += 5) {
    h.control("/companion?role=" + role + "&ms=" + i * 1000);
    h.advance(5000);
  }
};

test("a Tizen 10 helper starts the launcher's second helper, and again when the TV has ended it", () => {
  const h = tizen10();
  assert.equal(h.services.length, 0);
  assert.equal(h.state().spare, "missing");
  h.advance(120000); // three minutes after its own start, so that the TV never ends both at the same time
  assert.deepEqual(
    h.services.map(({ id, operation }) => [id, operation]),
    [[SPARE, "http://tizen.org/appcontrol/operation/service"]],
  );
  assert.equal(h.state().spare, "starting");
  hello(h, 600);
  assert.equal(h.state().spare, "ready");
  assert.equal(h.services.length, 1);
  h.advance(16000);
  assert.equal(h.services.length, 2, "it is gone, and the TV did not start it by itself");
  const lines = h.control("/check").history.map(({ detail }) => detail);
  for (const line of ["asked the TV for the spare helper", "the spare helper is there", "the spare helper is gone"]) {
    assert.ok(lines.includes(line), line);
  }
});

test("a missing second helper waits until it would outlive this one by minutes", () => {
  const h = tizen10();
  h.advance(120000);
  hello(h, 430); // until 614 seconds after its own start, and the TV looks at it every 600
  h.advance(160000);
  assert.equal(h.services.length, 1);
  h.advance(10000);
  assert.equal(h.services.length, 2);
});

test("a TV that does not start the second helper is asked less and less often", () => {
  const h = tizen10({ serviceError: { name: "NotFoundError" } });
  h.advance(3600000);
  assert.equal(h.state().spare, "failed");
  assert.equal(h.control("/check").history.at(-1).detail, "the TV did not start the spare helper (NotFoundError)");
  assert.ok(h.services.length >= 6 && h.services.length <= 9, h.services.length + " times in an hour");
  assert.equal(h.launches.length, 1);
});

test("only a Tizen 10 TV that is on gets a second helper", () => {
  const older = ready({ capability: false });
  older.advance(600000);
  assert.equal(older.services.length, 0);
  const h = tizen10();
  h.show();
  h.setPowerState("standby");
  h.advance(300000);
  assert.equal(h.services.length, 0);
});

test("the second helper says that it is there, takes over and starts the first one again", () => {
  let taken = true;
  const h = harness({ capability: false, platform: "10.0", inputs: {}, portInUse: () => taken });
  h.api.runAsSpare();
  h.api.onStart();
  h.advance(20000);
  assert.match(h.hellos[0].path, /^\/companion\?role=spare&ms=\d+$/);
  assert.equal(h.hellos.length, 5, "every five seconds");
  taken = false;
  h.advance(170000);
  assert.deepEqual(
    h.services.map(({ id }) => id),
    ["DclHome001.Watcher"],
  );
  hello(h, 60, "main");
  assert.equal(h.state().spare, "ready");
  assert.equal(h.services.length, 1);
});

// After an installation, a U8000H started both at the same moment. It then ended both at once every ten minutes.
test("the second helper starts anew when the TV would end both at the same time", () => {
  const together = (seconds, apartMs = 0, role = "spare") => {
    const h = tizen10();
    const startedAt = h.now() - 64000;
    const told = [];
    for (let i = 0; i < seconds; i += 5) {
      const age = h.now() - startedAt;
      if (h.control("/companion?role=" + role + "&ms=" + (age + apartMs)).start_anew) told.push(age);
      h.advance(5000);
    }
    return { h, told };
  };
  const { h, told } = together(130);
  assert.deepEqual(told, [184000], "so that this one can start it again three minutes before it ends itself");
  hello(h, 60);
  assert.equal(h.state().spare, "ready");
  assert.equal(h.services.length, 0, "the TV has started it again by itself");
  const lines = h.control("/check").history.map(({ detail }) => detail);
  assert.ok(lines.includes("the spare helper starts anew, to be ended at another time"));

  const missing = together(125).h;
  missing.advance(35000);
  assert.equal(missing.services.length, 0);
  missing.advance(15000);
  assert.equal(missing.services.length, 1, "the TV has not started it again by itself");

  assert.deepEqual(together(1300).told, [184000, 784000], "a helper that does not listen is not told all the time");
  assert.equal(together(130, 601000).told.length, 1, "started ten minutes before, and also ended at the same time");
  assert.equal(together(130, 115000).told.length, 1);
  for (const apartMs of [125000, 475000]) assert.equal(together(1300, apartMs).told.length, 0, "far enough apart");
  assert.equal(together(1300, 0, "main").told.length, 0, "a copy of this one");
});

test("a helper that waits ends itself when the working one tells it to start anew", () => {
  const h = harness({ capability: false, platform: "10.0", version: "3.7.109", portInUse: true });
  h.api.runAsSpare();
  h.api.onStart();
  for (const body of [{}, { start_anew: false }, "?"]) {
    h.advance(6000);
    h.hellos.at(-1).answer(body);
  }
  h.advance(6000);
  assert.equal(h.exits.length, 0);
  h.hellos.at(-1).answer({ start_anew: true });
  h.advance(3000);
  assert.equal(h.exits.length, 1);
  const { length } = h.hellos;
  h.advance(30000);
  assert.equal(h.hellos.length, length);
});

test("only the helper that has the port writes the log", () => {
  let taken = true;
  const saved = [];
  const diagnosticsStorage = {
    load: (done) => done(null, JSON.stringify([{ id: "a-1", at: 1, source: "ui", event: "ui.loaded", data: {} }])),
    save(value, done) {
      saved.push(JSON.parse(value).map(({ event }) => event));
      done(null);
    },
  };
  const h = harness({ capability: false, platform: "10.0", portInUse: () => taken, diagnosticsStorage });
  h.api.onStart();
  h.advance(30000);
  assert.equal(saved.length, 0);
  taken = false;
  h.advance(2000);
  assert.ok(saved.at(-1).includes("ui.loaded"), "what the helper before wrote is still there");
  assert.ok(saved.at(-1).includes("service.start"));
});

test("a helper whose first question about its folder leads to nothing still works and writes its log", () => {
  let questions = 0;
  let writes = 0;
  let ipControlHasFolder = false;
  const diagnosticsStorage = { load: (done) => done(null, null), save: (value, done) => ((writes += 1), done(null)) };
  const h = harness({
    capability: false,
    platform: "10.0",
    diagnosticsStorage,
    resolveFolder(path, done) {
      questions += 1;
      if (questions > 1) done({ toURI: () => "file:///private" });
    },
    ipControl: ({ filesystem }) => filesystem.resolve("wgt-private", () => (ipControlHasFolder = true)),
  });
  h.api.onStart();
  h.advance(2000);
  assert.equal(h.state().homeControl.mode, "watcher");
  assert.ok(h.state().heartbeats > 0);
  assert.ok(writes > 0);
  assert.ok(ipControlHasFolder);
  assert.ok(questions <= 3, "one answer is enough for everything that it saves");
});

test("a helper that starts after a gap says since when there was none", () => {
  const stored = new Map();
  const before = tizen10({ stored, bootedAt: 900000 });
  before.advance(120000);
  const later = () => {
    const h = harness({ capability: false, platform: "10.0", stored: new Map(stored), bootedAt: 900000 });
    h.advance(3600000);
    h.api.onStart();
    h.advance(1000);
    return h.control("/check").history;
  };
  const history = later();
  const gap = history.find(({ kind }) => kind === "gap");
  assert.equal(gap.detail, "no helper from here on, for 57 min with the TV on");
  assert.ok(gap.at <= before.now() && gap.at > before.now() - 61000);
  assert.deepEqual(
    history.map(({ at }) => at),
    history.map(({ at }) => at).sort((a, b) => a - b),
  );
  before.api.onExit();
  assert.match(later().find(({ kind }) => kind === "gap").detail, /The TV had stopped it$/);
});

test("behind an app the launcher page is closed, so that the TV does not take the helpers with it", () => {
  const behind = (options) => {
    const h = tizen10({ inputs: { 1: { name: PS5, on: true } }, ...options });
    h.advance(20000);
    h.control("/watch?id=" + NETFLIX);
    h.control("/hidden");
    h.show(NETFLIX);
    return h;
  };
  const h = behind();
  h.advance(15000);
  assert.equal(h.closings.length, 0, "a short look into an app leaves the page open");
  h.advance(10000);
  assert.equal(h.closings.length, 1);
  assert.equal(h.closings[0].path, "/api/v2/applications/" + SELF);
  assert.ok(h.control("/check").history.some(({ detail }) => detail === "closed the launcher behind " + NETFLIX));
  const before = h.launches.length;
  h.advance(3600000);
  assert.equal(h.closings.length, 1, "it is closed already");
  assert.equal(h.launches.length, before, "the app keeps the screen");
  h.show();
  h.advance(5000);
  assert.equal(h.launches.length, before + 1, "Home in the app opens the launcher anew");

  const stubborn = behind({ keepsOpen: true });
  stubborn.advance(3600000);
  assert.equal(stubborn.closings.length, 3, "a TV that does not close it is not asked for ever");

  const reopened = behind();
  reopened.advance(60000);
  const { length } = reopened.closings;
  for (let times = 0; times < 60; times += 1) {
    // From a PC or a phone, over the app. The TV says that the launcher runs before it is on screen.
    reopened.statuses.set(SELF, { running: true, visible: false });
    reopened.advance(3000);
    reopened.statuses.set(SELF, { running: false, visible: false });
    reopened.advance(38000);
  }
  assert.equal(reopened.closings.length, length, "a launcher that is just opening is left alone");

  for (const [path, why] of [
    ["/leave?input=HDMI:1&on=1", "a console"],
    ["/leave?input=TV", "Live TV"],
    ["/leave", "Samsung Home"],
  ]) {
    const other = tizen10({ inputs: { 1: { name: PS5, on: true } } });
    other.advance(20000);
    other.control(path);
    other.control("/hidden");
    other.show();
    other.advance(3600000);
    assert.equal(other.closings.length, 0, why);
  }
  const older = harness({ capability: false, platform: "9.0" });
  older.api.onStart();
  older.control("/watch?id=" + NETFLIX);
  older.show(NETFLIX);
  older.advance(3600000);
  assert.equal(older.closings.length, 0, "an older TV");
});

// The TV answers 404 for it, so nobody knows whether it is on screen. It can end everything behind such an app too.
test("the launcher page is also closed behind an app that the TV does not know", () => {
  const h = tizen10();
  h.advance(20000);
  h.control("/watch?id=ab12CD34ef.Crave");
  h.control("/hidden");
  h.show();
  h.advance(60000);
  assert.equal(h.closings.length, 1);
  assert.equal(h.launches.length, 1);
  assert.equal(h.state().watched, "ab12CD34ef.Crave");

  const failed = tizen10();
  failed.advance(20000);
  failed.control("/watch?id=ab12CD34ef.Crave");
  failed.show(SELF); // the app did not open
  failed.advance(60000);
  assert.equal(failed.closings.length, 0, "the launcher is on screen");
});

test("the launcher page stays open when an app does not keep the screen", () => {
  const h = inNetflix({ keepsOpen: true });
  const { length } = h.closings;
  h.suspend(3600000);
  h.show();
  h.advance(60000);
  assert.equal(h.closings.length, length, "after standby");
  h.control("/watch?id=" + NETFLIX);
  h.advance(60000);
  assert.equal(h.closings.length, length, "the app never came on screen");
});

test("standby, a power cut and the usual restarts are no gap", () => {
  const { createLifeSign } = serviceModules["./createLifeSign"];
  const stored = new Map();
  const storage = {
    exists: (key) => stored.has(key),
    getValue: (key) => stored.get(key),
    setValue: (key, value) => stored.set(key, value),
  };
  let tv = { at: 5000, awake: 5000, boot: "first", free: 61 };
  const newSign = () =>
    createLifeSign(storage, {
      awakeMs: () => tv.awake,
      bootId: () => tv.boot,
      freeMemoryMb: () => tv.free,
      now: () => tv.at,
    });
  assert.equal(newSign().gap(), null, "the first helper ever");
  newSign().beat();
  tv = { ...tv, at: 28800000, awake: 95000, free: 300 };
  assert.equal(newSign().gap(), null, "a night in standby");
  tv = { ...tv, awake: 605000 };
  assert.deepEqual(newSign().gap(), { at: 5000, awakeMs: 600000, freeMemoryMb: 61, stopped: false });
  tv = { ...tv, boot: "second" };
  assert.equal(newSign().gap(), null, "a power cut");
});

test("a helper that the TV has restarted does not log everything again, however often that happens", () => {
  const options = { inputs: { 1: { name: PS5, on: false } }, stored: new Map(), bootedAt: 900000 };
  let h = tizen10(options);
  h.control("/watch?id=" + NETFLIX);
  h.show(NETFLIX);
  h.advance(60000);
  const seen = h.control("/check").history.length;
  const newLines = () => h.control("/check").history.slice(seen);
  const restart = () => {
    const before = h;
    h = harness({ capability: false, platform: "10.0", ...options });
    for (const [id, value] of before.statuses) h.statuses.set(id, value);
    h.advance(before.now() - h.now() + 2000);
    h.api.onStart();
    h.advance(10000);
  };
  restart();
  assert.deepEqual(
    newLines().map(({ kind }) => kind),
    ["start", "restored"],
  );
  const [first] = newLines();
  for (let times = 0; times < 5; times += 1) restart();
  assert.deepEqual(
    newLines().map(({ kind }) => kind),
    ["start", "start", "restored"],
  );
  assert.deepEqual(newLines()[0], first, "when they began");
  assert.equal(newLines().at(-1).detail, "main helper carried on with " + NETFLIX);
  h.show();
  h.advance(3000);
  assert.equal(h.launches.length, 1);
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    fn();
    console.log("PASS " + name);
  } catch (error) {
    failed += 1;
    console.error("FAIL " + name + "\n" + error.stack);
  }
}
console.log(`${tests.length - failed}/${tests.length} watcher integration tests passed`);
if (failed) process.exitCode = 1;
