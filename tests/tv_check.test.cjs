const assert = require("node:assert/strict");
const { test } = require("node:test");

const { loadTypeScript } = require("./helpers/load_typescript.cjs");
const { createTvCheck } = loadTypeScript("launcher/src/settings/services/createTvCheck.ts");
const { describeTvCheck } = loadTypeScript("launcher/src/settings/services/describeTvCheck.ts");

const NETFLIX = "3201907018807";
const at = (time) => new Date("2026-12-22T" + time).getTime();
const reply = (changes = {}) => ({
  schema_version: 1,
  answers: { answered: 812, average_ms: 41, missing: 3, slowest_ms: 930 },
  checking_s: 725,
  companion: "ready",
  history: [
    { at: at("20:15:01"), kind: "open", detail: "opened " + NETFLIX },
    { at: at("20:15:02"), kind: "tv", detail: "DclHome001.Home is running, not on screen" },
    { at: at("20:15:03"), kind: "tv", detail: "HDMI:1 PlayStation 5 is on" },
  ],
  inputs: [{ key: "HDMI:1", name: "PlayStation 5", console: true, on: true }],
  inputs_readable: true,
  mode: "watcher",
  platform: 10,
  samsung_home: [
    { id: "com.samsung.tv.csfs", state: "works" },
    { id: "com.samsung.tv.home.mainhub", state: "unknown" },
  ],
  uptime_s: 8040,
  ...changes,
});
const names = { [NETFLIX]: "Netflix", "DclHome001.Home": "AeroTizen" };
const facts = (value) =>
  Object.fromEntries(describeTvCheck(value, names, "1.2.3").facts.map((fact) => [fact.name, fact.value]));

test("the TV check names apps and inputs and puts the newest line first", () => {
  assert.deepEqual(facts(reply()), {
    Version: "1.2.3 on Tizen 10",
    Helper: "watching for 12 min, a second one is ready, TV on for 2 h 14 min",
    TV: "812 answers, 41 ms on average, slowest 930 ms, 3 missing",
    HDMI: "HDMI 1 PlayStation 5: on",
    "Samsung Home": "csfs reported, mainhub not reported",
  });
  const { lines } = describeTvCheck(reply(), names, "1.2.3");
  assert.deepEqual(
    lines.map(({ text, time }) => time + " " + text),
    ["20:15:03 HDMI 1 PlayStation 5 is on", "20:15:02 AeroTizen is running, not on screen", "20:15:01 opened Netflix"],
  );
  assert.equal(new Set(lines.map(({ id }) => id)).size, lines.length);
});

test("the TV check says what the TV keeps from the helper", () => {
  const unknown = { companion: null, inputs: null, inputs_readable: false, uptime_s: null };
  const value = facts(reply({ checking_s: 40, mode: "blocked", ...unknown }));
  assert.equal(value.HDMI, "nothing listed (the helper cannot read the inputs itself)");
  assert.equal(value.Helper, "not watching (blocked)");
});

test("a long history keeps its newest lines", () => {
  const history = Array.from({ length: 80 }, (_, index) => ({
    at: at("20:00:00"),
    kind: "tv",
    detail: "line " + index,
  }));
  const { lines } = describeTvCheck(reply({ history }), names, "1.2.3");
  assert.equal(lines.length, 26);
  assert.equal(lines[0].text, "line 79");
});

test("the TV check asks the helper and reports why it cannot", () => {
  const requests = [];
  const check = createTvCheck(
    {
      apps: {
        getSnapshot: () => ({
          all: [
            { id: "org.tizen.netflix-app", name: "Netflix" },
            { id: "abc.Other", name: "Other" },
          ],
        }),
      },
      config: { APP_ID: "DclHome001.Home" },
      homewatch: { request: (path, done, failed) => requests.push({ path, done, failed }) },
    },
    () => "service_start_timeout",
  );
  assert.equal(check.getSnapshot().status, "idle");
  assert.equal(requests.length, 0, "nothing is asked before the page opens");
  check.refresh();
  assert.equal(requests[0].path, "/check");
  assert.equal(check.getSnapshot().status, "checking");
  check.refresh();
  requests[0].failed();
  assert.equal(check.getSnapshot().status, "checking", "an older request no longer counts");
  requests[1].done(reply());
  const { names: known, reply: received, status } = check.getSnapshot();
  assert.equal(status, "ready");
  assert.equal(received.platform, 10);
  assert.equal(known[NETFLIX], "Netflix");
  assert.equal(known["org.tizen.netflix-app"], "Netflix");
  assert.equal(known["DclHome001.Home"], "AeroTizen");
  for (const answer of [{}, { schema_version: 1 }, { schema_version: 2, history: [] }]) {
    check.refresh();
    requests.at(-1).done(answer);
    assert.equal(check.getSnapshot().status, "failed");
    assert.equal(check.getSnapshot().failure, "service_start_timeout");
  }
});
