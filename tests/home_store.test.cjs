"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");
const { serviceFactory, serviceSource } = require("./helpers/load_service.cjs");
const { loadTypeScript } = require("./helpers/load_typescript.cjs");
const { createPrivateFolder } = loadTypeScript("launcher/src/service/createPrivateFolder.ts");
const createStore = serviceFactory("home-store", "launcher/src/service/openHomeStore.ts");
const createMode = serviceFactory("home-mode", "launcher/src/service/createHomeMode.ts");
test(
  "private storage commits atomically and reloads a pending handoff",
  { skip: process.platform === "win32" && "TV directory fsync requires a POSIX filesystem" },
  () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "aerotizen-mode-test-"));
    try {
      let store;
      createStore(
        {
          filesystem: {
            resolve(name, done, failed, mode) {
              assert.equal(name, "wgt-private");
              assert.equal(mode, "rw");
              done({ toURI: () => pathToFileURL(directory).href });
            },
          },
        },
        (value) => {
          store = value;
        },
      );
      const mode = createMode(store, () => {});
      const result = mode.change({
        expected_mode: "watcher",
        expected_transaction: null,
        expected_baseline_sha256: null,
        mode: "hold",
        transaction: "a".repeat(32),
        baseline_sha256: "b".repeat(64),
      });
      assert.equal(result.mode, "hold");
      assert.equal(createMode(store, () => {}).read().mode, "hold");
      const files = fs.readdirSync(directory);
      assert.deepEqual(files, ["aerotizen-home-routing-v1.json"]);
      if (process.platform !== "win32") assert.equal(fs.statSync(path.join(directory, files[0])).mode & 0o777, 0o600);
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  },
);
test("failed private storage resolution stays blocked; absent API cannot permit a handoff", () => {
  createStore(
    {
      filesystem: {
        resolve(name, done, failed) {
          failed();
        },
      },
    },
    (store, failed) => {
      assert.equal(store, null);
      assert.equal(failed, true);
      assert.equal(createMode(store, () => {}, failed).read().mode, "blocked");
    },
  );
  createStore({}, (store) => {
    assert.equal(createMode(store, () => {}).read().persistent, false);
  });
});
test("private storage rejects nonlocal directory URIs", () => {
  createStore(
    {
      filesystem: {
        resolve(name, done) {
          done({ toURI: () => "https://example.com/" });
        },
      },
    },
    (store, failed) => {
      assert.equal(store, null);
      assert.equal(failed, true);
    },
  );
});

// A Tizen service always uses POSIX paths. Map that API to host files so Windows
// exercises real file writes/rename/readback too, with directory fsync modelled.
function portableStore(directory, events, failDirectorySync) {
  const virtual = "/private/storage with spaces";
  const parent = Symbol("directory descriptor");
  function local(name) {
    assert.equal(name.startsWith(virtual + "/"), true);
    return path.join(directory, name.slice(virtual.length + 1));
  }
  const adapter = {
    statSync: (name) => fs.statSync(local(name)),
    readFileSync: (name, encoding) => fs.readFileSync(local(name), encoding),
    writeFileSync: (descriptor, value, encoding) => fs.writeFileSync(descriptor, value, encoding),
    openSync(name, flags, mode) {
      if (name === virtual) {
        assert.equal(flags, "r");
        return parent;
      }
      return fs.openSync(local(name), flags, mode);
    },
    fsyncSync(descriptor) {
      events.push(descriptor === parent ? "directory-sync" : "file-sync");
      if (descriptor === parent) {
        if (failDirectorySync) throw new Error("directory sync failed");
      } else fs.fsyncSync(descriptor);
    },
    closeSync(descriptor) {
      if (descriptor !== parent) fs.closeSync(descriptor);
    },
    renameSync(from, to) {
      events.push("rename");
      fs.renameSync(local(from), local(to));
    },
    unlinkSync: (name) => fs.unlinkSync(local(name)),
  };
  const module = { exports: {} };
  vm.runInNewContext(serviceSource("home-store", "launcher/src/service/openHomeStore.ts"), {
    module,
    exports: module.exports,
    require(name) {
      assert.equal(name, "fs");
      return adapter;
    },
  });
  let storage;
  const factory = module.exports.default || module.exports;
  factory(
    {
      filesystem: {
        resolve(name, done) {
          done({ toURI: () => "file:///private/storage%20with%20spaces" });
        },
      },
    },
    (value, failed) => {
      assert.equal(failed, false);
      storage = value;
    },
  );
  return storage;
}

test("private storage handoff persists on any host through the Tizen filesystem contract", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "aerotizen-portable-mode-"));
  const events = [];
  try {
    const storage = portableStore(directory, events, false);
    const mode = createMode(storage, () => {});
    mode.change({
      expected_mode: "watcher",
      expected_transaction: null,
      expected_baseline_sha256: null,
      mode: "hold",
      transaction: "a".repeat(32),
      baseline_sha256: "b".repeat(64),
    });
    assert.equal(createMode(portableStore(directory, [], false), () => {}).read().mode, "hold");
    mode.change({
      expected_mode: "hold",
      expected_transaction: "a".repeat(32),
      expected_baseline_sha256: "b".repeat(64),
      mode: "native",
      transaction: "a".repeat(32),
      baseline_sha256: "b".repeat(64),
    });
    assert.equal(createMode(portableStore(directory, [], false), () => {}).read().mode, "native");
    assert.deepEqual(events, ["file-sync", "rename", "directory-sync", "file-sync", "rename", "directory-sync"]);
    assert.deepEqual(fs.readdirSync(directory), ["aerotizen-home-routing-v1.json"]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("private storage directory-sync failure blocks handoff on any host", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "aerotizen-portable-mode-failure-"));
  try {
    const events = [];
    const mode = createMode(portableStore(directory, events, true), () => {});
    assert.throws(
      () =>
        mode.change({
          expected_mode: "watcher",
          expected_transaction: null,
          expected_baseline_sha256: null,
          mode: "hold",
          transaction: "a".repeat(32),
          baseline_sha256: "b".repeat(64),
        }),
      /directory sync failed/,
    );
    assert.equal(mode.read().mode, "blocked");
    assert.deepEqual(events, ["file-sync", "rename", "directory-sync"]);
    assert.deepEqual(fs.readdirSync(directory), ["aerotizen-home-routing-v1.json"]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("a value in the background waits for nothing, the last one counts, and an ending process writes it at once", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "aerotizen-background-"));
  try {
    const open = () => {
      let store;
      const host = { filesystem: { resolve: (name, done) => done({ toURI: () => pathToFileURL(directory).href }) } };
      createStore(host, (value) => (store = value), "session.json", 100, true);
      return store;
    };
    const file = path.join(directory, "session.json");
    const store = open();
    assert.equal(store.exists("any"), false);
    for (let value = 1; value <= 50; value += 1) store.setValue("any", "value " + value);
    assert.equal(fs.existsSync(file), false, "nothing was written during the call");
    for (let wait = 0; wait < 100 && !(fs.existsSync(file) && store.getValue("any") === "value 50"); wait += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(store.getValue("any"), "value 50");
    assert.throws(() => store.setValue("any", "x".repeat(101)));

    const ending = open();
    ending.setValue("any", "half way");
    ending.setValue("any", "the last word");
    ending.settle();
    assert.equal(ending.getValue("any"), "the last word");
    await new Promise((resolve) => setTimeout(resolve, 200));
    ending.settle();
    assert.deepEqual(fs.readdirSync(directory), ["session.json"]);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

// A TV that does `answer(number, done, failed)` with each question about the folder.
function askingTv(answer) {
  let now = 0;
  let timer = null;
  const asked = [];
  const host = createPrivateFolder(
    {
      filesystem: {
        resolve(name, done, failed) {
          asked.push(now);
          answer(asked.length, done, failed);
        },
      },
    },
    {
      setTimeout: (callback, delay) => (timer = { at: now + delay, callback }),
      clearTimeout: () => (timer = null),
    },
  );
  const results = [];
  return {
    asked,
    results,
    want: (name) =>
      host.filesystem.resolve(
        "wgt-private",
        (directory) => results.push(name + " " + directory),
        () => results.push(name + " failed"),
      ),
    advance(ms) {
      const end = now + ms;
      while (timer && timer.at <= end) {
        const due = timer;
        now = due.at;
        timer = null;
        due.callback();
      }
      now = end;
    },
  };
}

test("one answer about the private folder serves everybody, also when the first question leads to nothing", () => {
  const answers = [];
  const tv = askingTv((number, done) => number > 1 && answers.push(done));
  tv.want("mode");
  tv.want("log");
  assert.deepEqual(tv.results, []);
  answers[0]("folder");
  assert.deepEqual(tv.results, ["mode folder", "log folder"]);
  tv.want("session");
  assert.equal(tv.results.at(-1), "session folder");
  tv.advance(60000);
  assert.deepEqual(tv.asked, [0, 0, 0]);
});

test("a TV that does not answer yet is asked about the private folder less and less often, but never given up", () => {
  let first;
  const tv = askingTv((number, done) => (first = first || done));
  tv.want("mode");
  tv.advance(60000);
  assert.deepEqual([...new Set(tv.asked)], [0, 2000, 6000, 12000, 20000, 30000, 42000, 56000]);
  assert.deepEqual(tv.results, []);
  first("folder"); // a late answer is as good as any
  assert.deepEqual(tv.results, ["mode folder"]);
  const { length } = tv.asked;
  tv.advance(600000);
  assert.equal(tv.asked.length, length);
});

test("a TV that keeps refusing the private folder has none, a single refusal does not count", () => {
  const once = askingTv((number, done, failed) => (number === 1 ? failed() : done("folder")));
  once.want("mode");
  assert.deepEqual(once.results, ["mode folder"]);
  const always = askingTv((number, done, failed) => failed());
  always.want("mode");
  assert.deepEqual(always.results, []);
  always.advance(2000);
  assert.deepEqual(always.results, ["mode failed"]);
  const { length } = always.asked;
  always.advance(60000);
  assert.equal(always.asked.length, length);
  const broken = askingTv(() => {
    throw new Error("no access");
  });
  broken.want("mode");
  broken.advance(2000);
  assert.deepEqual(broken.results, ["mode failed"]);
  assert.equal(createPrivateFolder(null, {}), null);
  assert.equal(createPrivateFolder({ filesystem: {} }, {}), null);
});
