const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadTypeScript } = require("./helpers/load_typescript.cjs");
const { createTestSettings } = require("./helpers/settings.cjs");
const { createNetworkService } = loadTypeScript("launcher/src/services/createNetworkService.ts");
const { createNetworkPlatform } = loadTypeScript("launcher/src/platform/tizen/createNetworkPlatform.ts");
const { describeNetwork } = loadTypeScript("launcher/src/status/presentation/network.ts");
const { translateEnglish } = require("./helpers/translate_english.cjs");

const harness = () => {
  const settings = createTestSettings();
  const preferenceListeners = new Set();
  const watches = new Set();
  const intervals = new Map();
  const reads = [];
  const details = [];
  const timeouts = new Map();
  let nextTimer = 0;
  const service = createNetworkService({
    settings: {
      getSnapshot: settings.getSnapshot,
      subscribe(listener) {
        preferenceListeners.add(listener);
        const unsubscribe = settings.subscribe(listener);
        return () => {
          preferenceListeners.delete(listener);
          unsubscribe();
        };
      },
    },
    platform: {
      read(done) {
        const request = { done, cancelled: false };
        reads.push(request);
        return () => {
          request.cancelled = true;
        };
      },
      readWifi: (done) => details.push(done),
      subscribe(listener) {
        watches.add(listener);
        return () => watches.delete(listener);
      },
    },
    timers: {
      setTimeout(callback, delay) {
        const id = nextTimer++;
        timeouts.set(id, { callback, delay });
        return id;
      },
      clearTimeout: (id) => timeouts.delete(id),
      setInterval(callback, delay) {
        const id = nextTimer++;
        intervals.set(id, { callback, delay });
        return id;
      },
      clearInterval(id) {
        intervals.delete(id);
      },
    },
  });
  return { service, settings, watches, preferenceListeners, intervals, reads, details, timeouts };
};

test("the network's name is only asked for on request, and answered once, also when the TV stays silent", () => {
  const h = harness();
  h.service.start();
  assert.equal(h.details.length, 0);
  const answers = [];
  h.service.describeWifi((details) => answers.push(details));
  h.details[0]({ address: "192.0.2.10", name: "Home" });
  assert.deepEqual(answers, [{ address: "192.0.2.10", name: "Home" }]);
  assert.equal(h.timeouts.size, 0);
  h.service.describeWifi((details) => answers.push(details));
  const [{ callback, delay }] = h.timeouts.values();
  assert.equal(delay, 2000);
  callback();
  h.details[1]({ address: null, name: "Too late" });
  assert.deepEqual(answers[1], { address: null, name: null });
  assert.equal(answers.length, 2);
});

test("the TV's network details are used where they make sense", () => {
  const read = (value, system = true) => {
    let answer;
    const systeminfo = {
      getPropertyValue(property, done, failed) {
        assert.equal(property, "WIFI_NETWORK");
        if (value === "throws") throw new Error("NotSupportedError");
        if (value === "fails") failed();
        else done(value);
      },
    };
    const host = { navigator: {}, addEventListener() {}, removeEventListener() {} };
    if (system) host.tizen = { systeminfo };
    createNetworkPlatform(host).readWifi((details) => (answer = details));
    return answer;
  };
  assert.deepEqual(read({ ssid: " Home ", ipAddress: "192.0.2.10" }), { address: "192.0.2.10", name: "Home" });
  for (const value of [{ ssid: "", ipAddress: 7 }, {}, null, "fails", "throws"]) {
    assert.deepEqual(read(value), { address: null, name: null });
  }
  assert.deepEqual(read({}, false), { address: null, name: null });
});

test("the connection is described in one line, with only what the TV tells", () => {
  const line = (kind, strength, name = null, address = null) =>
    describeNetwork({ kind, strength, visible: true }, { address, name }, translateEnglish);
  assert.equal(line("wifi", 1, "Home", "192.0.2.10"), "Connected to Home · Strong signal · 192.0.2.10");
  assert.equal(line("wifi", 0.5, "Home"), "Connected to Home · Medium signal");
  assert.equal(line("wifi", 0.2), "Connected over Wi-Fi · Weak signal");
  assert.equal(line("wifi", null, null, "192.0.2.10"), "Connected over Wi-Fi · 192.0.2.10");
  assert.equal(line("ethernet", null), "Connected by cable");
  assert.equal(line("offline", null), "Not connected to the internet");
  assert.equal(line("unknown", null), "Network status unavailable");
});

test("consumers share one native watch and poller; reads and subscriptions perform no hardware work", () => {
  const h = harness();
  h.service.subscribe(() => {});
  h.service.subscribe(() => {});
  const initial = h.service.getSnapshot();
  assert.equal(h.service.getSnapshot(), initial);
  assert.equal(h.reads.length, 0);
  assert.equal(h.watches.size, 0);
  assert.equal(h.intervals.size, 0);
  h.service.start();
  h.service.start();
  h.service.subscribe(() => {});
  assert.equal(h.reads.length, 1);
  assert.equal(h.watches.size, 1);
  assert.equal(h.intervals.size, 1);
  assert.equal(h.intervals.get(0).delay, 60_000);
  h.intervals.get(0).callback();
  assert.equal(h.reads.length, 2);
  assert.equal(h.reads[0].cancelled, true);
  h.service.dispose();
});

test("unchanged polling and unrelated preferences retain snapshot identity and do not notify views", () => {
  const h = harness();
  let updates = 0;
  h.service.subscribe(() => updates++);
  h.service.start();
  h.reads[0].done({ kind: "wifi", strength: 0.5 });
  const wifi = h.service.getSnapshot();
  assert.equal(updates, 1);
  assert.equal(Object.isFrozen(wifi), true);
  h.intervals.get(0).callback();
  h.reads[1].done({ kind: "wifi", strength: 0.5 });
  h.settings.update({ background: "black", language: "de" });
  assert.equal(h.service.getSnapshot(), wifi);
  assert.equal(updates, 1);
  const reads = h.reads.length;
  h.settings.update({ showNetwork: false });
  assert.equal(h.service.getSnapshot().visible, false);
  assert.equal(h.service.getSnapshot().kind, "wifi");
  assert.equal(h.service.getSnapshot().strength, 0.5);
  assert.equal(updates, 2);
  assert.equal(h.reads.length, reads, "visibility changes need no hardware query");
  h.service.dispose();
});

test("superseded readings cannot overwrite a newer result", () => {
  const h = harness();
  h.service.start();
  h.service.refresh();
  h.reads[1].done({ kind: "ethernet", strength: null });
  const ethernet = h.service.getSnapshot();
  h.reads[0].done({ kind: "wifi", strength: 0.1 });
  assert.equal(h.service.getSnapshot(), ethernet);
  h.service.dispose();
});

test("disposal releases timer zero, platform watches, settings and consumers; late callbacks are inert", () => {
  const h = harness();
  let updates = 0;
  h.service.subscribe(() => updates++);
  h.service.start();
  const latePreference = [...h.preferenceListeners][0];
  const lateWatch = [...h.watches][0];
  const lateTimer = h.intervals.get(0).callback;
  h.service.dispose();
  h.service.dispose();
  assert.equal(h.reads[0].cancelled, true);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.watches.size, 0);
  assert.equal(h.preferenceListeners.size, 0);
  const state = h.service.getSnapshot();
  h.settings.update({ showNetwork: false });
  latePreference();
  lateWatch();
  lateTimer();
  h.reads[0].done({ kind: "ethernet", strength: null });
  h.service.start();
  h.service.refresh();
  assert.equal(h.service.getSnapshot(), state);
  assert.equal(h.reads.length, 1);
  assert.equal(updates, 0);
});

test("disposing during a synchronous result cancels its returned handle", () => {
  const settings = createTestSettings();
  let cancelled = 0;
  const service = createNetworkService({
    settings,
    platform: {
      read(done) {
        done({ kind: "ethernet", strength: null });
        return () => cancelled++;
      },
      subscribe: () => () => {},
    },
    timers: { setInterval: () => 0, clearInterval() {} },
  });
  service.subscribe(() => service.dispose());
  service.start();
  assert.equal(cancelled, 1);
});
