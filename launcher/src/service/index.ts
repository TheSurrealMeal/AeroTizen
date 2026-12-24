import type { ClientRequest, IncomingMessage, Server, ServerResponse } from "http";

import type { DiagnosticHealth, DiagnosticRecord, DiagnosticStorage } from "../contracts/diagnostics";
import type { HelperRole } from "../contracts/homeWatcher";
import { HOME_WATCHER_PATHS, SERVICE_OPERATION } from "../contracts/homeWatcher";
import type { TvCheckEntry, TvCheckReply } from "../contracts/tvCheck";
import { TV_CHECK_SCHEMA_VERSION } from "../contracts/tvCheck";
import type contextFactory from "../diagnostics/context";
import type { DiagnosticsStorageHost } from "../diagnostics/service/openDiagnosticsStore";
import type storageFactory from "../diagnostics/storage";

import type artFactory from "./createArtMode";
import type { ArtModeStatus } from "./createArtMode";
import type { CompanionNews } from "./createCompanion";
import { createCompanion, HELLO_INTERVAL_MS, isHelperRole } from "./createCompanion";
import type modeFactory from "./createHomeMode";
import { createHomeSignal, SAMSUNG_HOME_IDS } from "./createHomeSignal";
import type { InputMonitorHost } from "./createInputMonitor";
import { createInputMonitor, readInputReport } from "./createInputMonitor";
import type ipControlFactory from "./createIpControl";
import type { IpControlServiceHost } from "./createIpControl";
import { createLauncherView } from "./createLauncherView";
import type { LifeGap } from "./createLifeSign";
import { createLifeSign, LIFE_SIGN_FILENAME, MAX_LIFE_SIGN_CHARACTERS } from "./createLifeSign";
import { createPageCloser } from "./createPageCloser";
import { createPrivateFolder } from "./createPrivateFolder";
import { createTvLog, inputPort } from "./createTvLog";
import { createUpdateCheck } from "./createUpdateCheck";
import type { WatchedInput } from "./createWatcherSession";
import { createWatcherSession, MAX_WATCHER_SESSION_CHARACTERS, WATCHER_SESSION_FILENAME } from "./createWatcherSession";
import type storeFactory from "./openHomeStore";
import {
  LAUNCHER_APP_ID,
  LOOPBACK_HOST,
  SAMSUNG_API_PORT,
  SAMSUNG_APPLICATIONS_PATH,
  SAMSUNG_INFO_PATH,
  WATCHER_PORT,
} from "./protocol";

type ServiceTimer = ReturnType<typeof setTimeout>;
type ApiReply = Readonly<Record<string, unknown>>;
type TvCapability = "unknown" | "frame" | "non-frame" | "not-advertised";

interface AppStatus {
  readonly running: boolean;
  readonly visible: boolean;
}

interface AppSnapshot {
  /** The TV said something about these, even if only that it does not know them. */
  answered: Record<string, boolean>;
  complete: boolean;
  running: Record<string, boolean>;
  timedOut?: boolean;
  visible: string | null;
}

type VisibleApp = AppSnapshot & { visible: string };

const hasVisibleApp = (result: AppSnapshot): result is VisibleApp => result.visible !== null;

interface SnapshotOptions {
  /** Instead of all installed apps. */
  readonly ids?: readonly string[];
  /** Report what is known by then, for an answer that cannot wait for a slow TV. */
  readonly limitMs?: number;
  /** How many to ask at once. */
  readonly parallel?: number;
}

interface LaunchCandidate {
  readonly epoch: number;
  readonly reason: string;
  timer: ServiceTimer | undefined;
  readonly watched: string | null;
}

interface OpenInput extends WatchedInput {
  key: string | null;
  /** When its device was first seen off, or 0 while it is on. */
  offSince: number;
  readonly openedAt: number;
  seenOn: boolean;
}

interface WatcherState {
  apps: string[];
  epoch: number;
  guard: {
    capability: TvCapability;
    artMode: ArtModeStatus | "not-supported";
    pending: { reason: string; at: number } | null;
    lastBlocked: string | null;
    launchCalls: number;
    history: TvCheckEntry[];
  };
  heartbeats: number;
  hiddenSince: number;
  /** The external input on screen. It is only set while `leaving`. */
  input: OpenInput | null;
  last: string | null;
  lastLaunch: number;
  leaving: boolean;
  running: Record<string, boolean>;
  seen: boolean;
  selfVisible: boolean | null;
  /** A device was taken for switched off while it only dropped its signal for a moment. */
  signalDrops: boolean;
  snapAt?: number;
  /** The TV was last found in standby. */
  standby: boolean;
  startup?: ApiReply;
  unseenScanAt?: number;
  watchAt: number;
  watched: string | null;
  watchedHiddenSince: number;
  watchedRan?: boolean;
  watchedStoppedSince?: number;
}

/** The same thing in the names and values that a log report lets through. */
interface ReportedEvent {
  readonly data: Readonly<Record<string, unknown>>;
  readonly name: string;
}

interface ServiceDiagnostics {
  attach(storage: DiagnosticStorage): void;
  flushStorage(): void;
  ingest(events: unknown): boolean;
  record(name: string, data?: unknown): void;
  snapshot(): { schema_version: 1; records: DiagnosticRecord[]; health?: DiagnosticHealth };
}

interface ServiceDiagnosticContext {
  accept(value: unknown): void;
  enrich(snapshot: object, control: ReturnType<ReturnType<typeof modeFactory>["read"]>, state: WatcherState): object;
  start(): void;
}

declare const tizen: DiagnosticsStorageHost &
  InputMonitorHost &
  IpControlServiceHost & {
    readonly application: {
      getCurrentApplication?(): { exit(): void };
      launch(id: string, ready: () => void, failed: (error?: { message?: string } | null) => void): void;
      launchAppControl?(control: unknown, id: string, ready: () => void, failed: (error?: unknown) => void): void;
    };
    readonly ApplicationControl?: new (operation: string) => unknown;
  };
declare const __dirname: string;
declare const require: {
  (name: "fs"): typeof import("fs");
  (name: "http"): typeof import("http");
  (name: "os"): typeof import("os");
  (name: "url"): typeof import("url");
  (name: "./artmode"): typeof artFactory;
  (name: "./home-mode"): typeof modeFactory;
  (name: "./home-store"): typeof storeFactory;
  (name: "./ip-control"): typeof ipControlFactory;
  (name: "./diagnostics"): { createDiagnostics(source: "service"): ServiceDiagnostics };
  (name: "./diagnostics-context"): typeof contextFactory;
  (name: "./diagnostics-store"): typeof storageFactory;
  (name: "../js/build-info"): unknown;
};

const object = (value: unknown): ApiReply | null =>
  value !== null && typeof value === "object" ? (value as ApiReply) : null;
const parseObject = (text: string) => {
  try {
    return object(JSON.parse(text));
  } catch (e) {
    return null;
  }
};
const errorMessage = (value: unknown) => {
  const message = object(value)?.message;
  return typeof message === "string" ? message : undefined;
};
const eventBatch = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value;
  }
  const packet = object(value);
  return packet?.schema_version === DIAGNOSTIC_SCHEMA_VERSION ? packet.records : null;
};

const isAppStatus = (value: ApiReply | null): value is ApiReply & AppStatus =>
  value !== null && typeof value.running === "boolean" && typeof value.visible === "boolean";

const tvCapability = (info: ApiReply | null): TvCapability => {
  const device = object(info?.device);
  const flag = device?.FrameTVSupport;
  if (flag === true || flag === "true") {
    return "frame";
  }
  if (flag === false || flag === "false") {
    return "non-frame";
  }
  const validDevice =
    device &&
    !Array.isArray(device) &&
    ((typeof device.modelName === "string" && device.modelName.length > 0) ||
      (typeof device.model === "string" && device.model.length > 0) ||
      device.PowerState === "on" ||
      device.PowerState === "standby" ||
      device.PowerState === "off");
  return validDevice && !Object.prototype.hasOwnProperty.call(device, "FrameTVSupport") ? "not-advertised" : "unknown";
};

// Background watcher that makes the launcher behave like the TV's home screen.
// Hidden web apps are frozen on retail TVs, so this runs as a Tizen web service started at
// boot. It polls the TV's local API (port 8001) and relaunches the launcher when Samsung
// Home covers it, while standing aside for apps opened elsewhere (e.g. a phone cast).
//
// Frame TVs get an extra guard: Art Mode also hides the launcher, so every relaunch there
// needs two fresh "Art Mode off" replies and a recheck of the screen. Other TVs keep the
// fast path (short grace period, direct relaunch). The launcher talks to this service over
// http://127.0.0.1:47790.
const http = require("http");
const createArtMode = require("./artmode");
let diagnostics: ServiceDiagnostics = {
  record: function () {},
  flushStorage: function () {},
  attach: function () {},
  ingest: function () {
    return false;
  },
  snapshot: function () {
    return { schema_version: 1, records: [] };
  },
};
try {
  diagnostics = require("./diagnostics").createDiagnostics("service");
} catch (e) {
  /* optional diagnostics */
}
let diagnosticContext: ServiceDiagnosticContext = {
  start: function () {},
  accept: function () {},
  enrich: function (value: object) {
    return value;
  },
};
try {
  diagnosticContext = require("./diagnostics-context")();
} catch (e) {
  /* optional metadata */
}
let build: unknown = null;
try {
  build = require("../js/build-info");
} catch (e) {
  /* optional metadata */
}
const update = createUpdateCheck(build, function () {
  return require("fs").readFileSync(__dirname + "/../js/build-info.js", "utf8");
});
const SELF = LAUNCHER_APP_ID;
const HIDDEN_GRACE_MS = 250; // non-Frame: Samsung Home appears almost at once
const FRAME_HIDDEN_GRACE_MS = 1500; // Frame: give Art Mode time to report before reclaiming
const WATCHED_HIDDEN_GRACE_MS = 1500; // non-Frame: an app can briefly report invisible during transitions
const APP_GRACE_MS = 2500;
const WATCH_STOP_GRACE_MS = 1500; // a watched app must stay stopped this long before it's dropped
const WATCH_COVER_GRACE_MS = 10000; // an app the launcher opened may take this long to cover it
const INVENTORY_SCAN_INTERVAL_MS = 5000; // other apps, while a watched one never reported visible
const STORE_SCAN_INTERVAL_MS = 15000; // slower where store IDs say what is visible, so less load on the TV
const APP_START_GRACE_MS = 5000; // a slow TV can take this long to show an app that is already running
const APP_START_POLL_MS = 1000;
const NEXT_APP_SCAN_MS = 1500;
const LAST_LOOK_MS = 2000;
const NOT_RUNNING = -1;
const NEW_APP_MS = 10000; // an app that was just opened can still be loading
const NEW_APP_HIDDEN_GRACE_MS = 3000;
const UNKNOWN_APP_POLL_MS = 1000;
const BOOT_DELAY_MS = 3000;
const BOOT_FALLBACK_MS = 15000; // launch anyway if the TV type is still unknown
const LATE_BOOT_FALLBACK_MS = 45000; // the same where a late answer can still say what is on screen
const BOOT_SESSION_RETRY_MS = 250;
const RECENT_BOOT_SECONDS = 180; // a service started later than this after power-on was restarted by the TV
const WAKE_GAP_MS = 10000; // the TV suspends the service in standby, so its timers stop
const HELD_UP_MS = 1500; // shorter than that, but too long for a check that runs every WATCHER_POLL_INTERVAL_MS
const WAKE_LOOK_DELAY_MS = 800;
const WAKE_PATIENCE_MS = 10000; // how long missing answers count as "wait a moment" just after standby
const COLD_PATIENCE_MS = 15000; // and after a power-on, when every app is asked about
const WAKE_RETRY_MS = 300;
const WAKE_APPS_MS = 200; // the answers about apps, asked for at the same moment, can come in right behind
const WAKE_POWER_POLL_MS = 1000; // a question from the first second can stay unanswered, so another one follows
const WAKE_POWER_OFF_POLL_MS = 400;
const WAKE_SETTLE_MS = 8000; // the TV's own start screen can come up over the launcher for about this long
const WAKING_BASELINE_MS = 15000; // reading the inputs holds up a TV that is still waking up
const HANDOVER_MS = 30000; // the TV can take this long to notice the console that switched it on
const HANDOVER_AGAIN_MS = 15000;
const COLD_SETTLE_MS = 15000; // like WAKE_SETTLE_MS after a power-on, when the launcher has to start first
const BACK_DELAY_MS = 3000; // a console that goes off can come on for a moment
const WAKING_MS = 20000; // the TV answers slowly for about this long after standby
const WAKING_REPLY_MS = 3000;
const GIVE_BACK_MS = 5000; // an app opened while the launcher was on its way gets the screen back within this
const GIVE_BACK_POLL_MS = 250;
const CLOCK_STEP_MS = 5000;
const INPUT_TAKEOVER_MS = 45000; // a console can take this long from waking up to showing its picture
const FRESH_SCREEN_MS = INPUT_TAKEOVER_MS; // after a power-on, standby or restart, nobody says what is on screen
const INPUT_BASELINE_MS = 5000;
const INPUT_POLL_MS = 1500; // kept slow: a game may be running
const INPUT_READ_MS = 1000;
const STANDBY_POLL_MS = 5000;
const STANDBY_SOON_POLL_MS = 500; // for the first minutes, before the TV suspends the service
const STANDBY_SOON_MS = 300000;
// A console can drop its signal for a moment when a game starts. A PlayStation 5 on a U8000H from 2026 was listed as
// on all along in two hours of play, and that TV shows its empty antenna input right after it is switched off.
const INPUT_OFF_MS = 3000;
const INPUT_OFF_LONG_MS = 8000; // where it has taken longer than that before
const INPUT_BACK_MS = 15000; // switching a console off and on again takes longer than this
const REPEATED_COVER_MS = 30000;
const REPEATED_COVERS = 2;
const REPEATED_COVERS_CONSOLE = 1;
const LISTEN_RETRY_MS = 500; // a helper that waits takes over at once, because the launcher may be about to open an app
const RETIRE_DELAY_MS = 100; // the reply goes out first
const RETIRE_LIMIT_MS = 1500;
const SESSION_WAIT_MS = 5000;
const SESSION_SAVE_DELAY_MS = 100;
const MILLISECONDS_PER_SECOND = 1000;
const NANOSECONDS_PER_MILLISECOND = 1000000;
const BYTES_PER_MEGABYTE = 1024 * 1024;
const BOOT_ID_FILE = "/proc/sys/kernel/random/boot_id";
const BOOT_ID = /^[a-f0-9-]{36}$/;
const PLATFORM_VERSION_KEY = "http://tizen.org/feature/platform.version";
const STORE_VISIBILITY_PLATFORM = 10; // from Tizen 10 on, the local API knows store apps only by their store ID
const BACKGROUND_RULES_PLATFORM = 10; // from here on, the TV ends services in the background
const STORE_ID = /^\d{8,}$/;
const HDMI_INPUT = /^HDMI:\d{1,3}$/;
const LIVE_TV_INPUT = "TV";
// These have a button on Samsung's remotes, which works in any app. It does not switch every TV on: a U8000H from
// 2026 ignores it in standby. The TV reports them under their store ID and opens them under the other one.
const REMOTE_BUTTON_APPS: Readonly<Record<string, string | undefined>> = {
  "3201907018807": "org.tizen.netflix-app",
  "3201910019365": "org.tizen.primevideo",
  "3201901017640": "MCmYXNxgcu.DisneyPlus",
  "111299001912": "9Ur5IzDKqV.TizenYouTube",
};
const OPENED_HERE = "external input opened";
const DEVICE_OFF = "device turned off";
const TV_ON = "TV switched on";
const API_REQUEST_TIMEOUT_MS = 1500;
const MAX_API_REPLY_CHARACTERS = 65536;
const LAUNCH_COOLDOWN_MS = 2000;
const LAUNCH_PATIENCE_MS = 8000; // how long the TV can take to say that the launcher opened
const PAGE_START_MS = 15000; // a launcher page that was closed starts first, which took 9 seconds after 3 hours in an app
const PAGE_LOST_MS = 4000; // by then it runs, or the TV has dropped the launch
const PAGE_START_POLL_MS = 500; // the TV has enough to do meanwhile
const ART_FRESH_TIMEOUT_MS = 2500; // longest a fresh Art Mode read waits for its reply (see createArtMode)
const SCAN_WATCHDOG_MS = 5000; // three questions in a row, each with its own API_REQUEST_TIMEOUT_MS
const WAKING_WATCHDOG_MS = 9500; // the same with WAKING_REPLY_MS
const MAX_PARALLEL_STATUS_REQUESTS = 4; // a slow local API is not asked for the whole inventory at once
const MAX_PARALLEL_AFTER_STANDBY = 8;
const SLOW_SCAN_MS = 4000; // longer inventory scans are logged so slow TVs show up in reports
const CAPABILITY_RETRY_MS = 5000;
const NO_ANSWER_RETRY_MS = 500;
const WATCHER_POLL_INTERVAL_MS = 300;
const GUARD_HISTORY_LIMIT = 100;
const SAVED_HISTORY_LIMIT = 60;
const MAX_MODE_REQUEST_CHARACTERS = 4096;
const MAX_EVENT_BATCH_CHARACTERS = 16384;
const MAX_EVENT_BATCH_RECORDS = 24;
const DIAGNOSTIC_SCHEMA_VERSION = 1;
const MAX_STARTUP_TRACE_CHARACTERS = 4096;
const MAX_STARTUP_MARKS = 32;
const SECONDS_PER_MINUTE = 60;
const HOME_CONTROL_PATH = "/control/home";
const DIAGNOSTIC_PATHS = { logs: "/diagnostics/logs", events: "/diagnostics/events" } as const;
const LOCAL_CONTROL_MARKER = "1";
// What a request says about the launcher page. It is about to be covered when it opens something.
const PAGE_REPORTS: Readonly<Record<string, boolean | null>> = {
  "/hidden": false,
  "/home": true,
  "/leave": null,
  "/shown": true,
  "/watch": null,
};

// Log reports only let through the reasons that they know.
const LAUNCH_EVENTS: Readonly<Record<string, ReportedEvent | undefined>> = {
  [DEVICE_OFF]: { name: "watcher.launch", data: { reason: "off" } },
  [TV_ON]: { name: "watcher.launch", data: { reason: "on" } },
};

const HTTP_STATUS = {
  ok: 200,
  badRequest: 400,
  forbidden: 403,
  notFound: 404,
  methodNotAllowed: 405,
  conflict: 409,
  tooLarge: 413,
  unsupportedMedia: 415,
} as const;

let started = false;
let stopped = false;
let retiring = false;
let server: Server | null = null;
let interval: ServiceTimer | undefined;
let capabilityRetry: ServiceTimer | undefined;
let busy = false;
let scanNumber = 0;
let abortScan: (() => void) | null = null;
let cancelGuardScan: (() => void) | null = null;
let pending: LaunchCandidate | null = null;
let bootUntil = 0;
let bootDone = false;
let bootHeld = false; // the boot fallback waits for the watched app to leave the screen
let bootFallback: ServiceTimer | undefined;
let bootTimer: ServiceTimer | undefined;
let listenRetry: ServiceTimer | undefined;
let duplicate = false;
// The launcher has two services that run this same code. This says which one this process is.
let role: HelperRole = "main";
const HELPER_NAMES: Readonly<Record<HelperRole, string>> = { main: "main helper", spare: "spare helper" };
let companion: ReturnType<typeof createCompanion> | null = null;
let helloAt: number | null = null;
let lifeSign: ReturnType<typeof createLifeSign> | null = null;
let settleLifeSign: (() => void) | undefined;
let session: ReturnType<typeof createWatcherSession> | null = null;
let settleSession: (() => void) | undefined;
let sessionReady = false;
// Looking at the screen after a restart. Nothing is decided until that scan ends.
let restoring = false;
let sessionDeadline: ServiceTimer | undefined;
let sessionSave: ServiceTimer | undefined;
// Set once the launcher reports what is on screen; a saved session is older than that.
let launcherReported = false;
let lastTickAt = 0;
let poweredOnAt: number | null = null;
let freshUntil = 0;
let lookAgainAt = 0;
// When the TV came back from standby, until the launcher is back or something else has the screen.
let wokeAt = 0;
let wakingUntil = 0;
// When somebody last switched the TV on after standby, until an app or a device is opened.
let switchedOnAt = 0;
// Until then, the launcher page puts a console that is on on screen, because that is what switched the TV on.
let consoleUntil = 0;
let consoleDelayMs = 0;
// Until then, it is the TV's own start screen that covers the launcher, and not a console that took the screen.
let startScreenUntil = 0;
// The device that was last taken for switched off.
let lastOff: { readonly key: string; readonly at: number } | null = null;
// What the TV itself says it is set to, as far as the launcher page can ask it. Only for the log.
let reportedInput: string | null = null;
// The TV's own start screen comes up over the launcher once at most. After that, it is something else.
let ownScreenSeen = false;
let watchedBeforeStandby: string | null = null;
// The TV was switched on without this service, so somebody can have opened any app before it started.
let coldStart = false;
// When the TV was found in standby.
let standbySince = 0;
// The apps that it has not asked about since then.
let unasked: readonly string[] = [];
let pageRuns = false; // the launcher page, as far as the TV or the page itself has said since it was last opened
let pageStartsSince = 0; // since when the launcher page has been starting anew, or 0
// When the launcher was last opened, until the TV says that it did so or that it could not.
let launchingSince = 0;
let giveBackNumber = 0;
let watchedSince = 0;
// Started as the watched app went off screen, so somebody opened it with its button on the remote.
let nextApp: string | null = null;
// Which apps have not been asked about since then, or null while the watched app is on screen.
let nextAppsLeft: readonly string[] | null = null;
let inputBusy = false;
let inputCheckAt = 0;
let inputAppTurn = 0;
let inputAppSeen: string | null = null;
// Times the launcher came back over something that was not a known app.
let returns: number[] = [];
// The launcher was on screen since its last return, so the next cover is a new one.
let shownSinceReturn = true;
let platform: number | undefined;
// IDs that this TV reported visible, and IDs that it does not know.
const reportedVisible: Record<string, boolean> = {};
let unknownIds: Record<string, boolean> = {};
// When an app was first seen running, or 0 once it has been on screen.
const runningSince: Record<string, number> = {};
const state: WatcherState = {
  watched: null,
  seen: false,
  leaving: false,
  apps: [],
  running: {},
  selfVisible: null,
  hiddenSince: 0,
  input: null,
  watchedHiddenSince: 0,
  watchAt: 0,
  lastLaunch: 0,
  last: null,
  signalDrops: false,
  standby: false,
  epoch: 0,
  heartbeats: 0,
  guard: {
    capability: "unknown",
    artMode: "unknown",
    pending: null,
    lastBlocked: null,
    launchCalls: 0,
    history: [],
  },
};
const createHomeMode = require("./home-mode");
let homeMode = createHomeMode(null, updateMode, true);
let modeLoaded = false;
// The log only says when the mode is not the usual one, because the TV restarts this service all the time.
let loggedMode = "watcher";
// The TV can start this service twice. Only the instance that owns WATCHER_PORT gets the
// launcher's inventory and watch requests, so no other instance may reclaim Home.
let ownsPort = false;
function watcherEnabled() {
  return !stopped && ownsPort && homeMode.read().mode === "watcher";
}

// Shown on the TV check page, with app and input names in place of IDs.
function note(kind: string, detail: string) {
  state.guard.history.push({ at: Date.now(), kind: kind, detail: detail });
  if (state.guard.history.length > GUARD_HISTORY_LIMIT) {
    state.guard.history.shift();
  }
}
// Log reports drop event names and reasons that they do not know, so those need an `event`.
function record(kind: string, detail: string, event?: ReportedEvent) {
  diagnostics.record(event ? event.name : "watcher." + kind, event ? event.data : { reason: detail });
  note(kind, detail);
}
function block(reason: string) {
  if (state.guard.lastBlocked !== reason) {
    record("blocked", reason);
  }
  state.guard.lastBlocked = reason;
}
const tvLog = createTvLog(
  function (fact) {
    record("tv", fact.detail, { name: fact.event, data: fact.data });
  },
  function () {
    return Date.now();
  },
);
const tizenHost = typeof tizen !== "undefined" ? tizen : null;
const clock = {
  now: function () {
    return Date.now();
  },
  setTimeout: function (callback: () => void, delay: number) {
    return setTimeout(callback, delay);
  },
  clearTimeout: function (timer: ServiceTimer) {
    clearTimeout(timer);
  },
};
const inputs = createInputMonitor(tizenHost, clock, tvLog.inputs);
const storageHost = createPrivateFolder(tizenHost, clock);
const homeSignal = createHomeSignal(appStatus, function () {
  return Date.now();
});
const launcherView = createLauncherView(
  function () {
    return Date.now();
  },
  function () {
    record("tv", SELF + " is misreported, so its own page is followed", {
      name: "watcher.capability",
      data: { app_id: SELF, status: "unconfirmed" },
    });
  },
);
const pageCloser = createPageCloser({
  ask: function (done) {
    appStatus(SELF, done);
  },
  close: closeLauncher,
  isBehindApp: function () {
    return (
      !!state.watched &&
      state.watched !== SELF &&
      // The TV does not say whether an app that it does not know is on screen.
      (state.seen || !!unknownIds[state.watched]) &&
      !state.watchedHiddenSince &&
      !state.leaving &&
      !state.standby &&
      !isWaking() &&
      watcherEnabled()
    );
  },
  now: function () {
    return Date.now();
  },
});

function uptimeSeconds() {
  try {
    const uptime = require("os").uptime();
    return typeof uptime === "number" && isFinite(uptime) && uptime > 0 ? uptime : null;
  } catch (e) {
    return null;
  }
}
function bootId() {
  try {
    const id = require("fs").readFileSync(BOOT_ID_FILE, "utf8").trim();
    return BOOT_ID.test(id) ? id : null;
  } catch (e) {
    return null;
  }
}
// The TV corrects its clock from the network after a power cut. That moves the power-on time, while
// a night in standby does not.
function clockWasCorrected() {
  const uptime = uptimeSeconds();
  const before = poweredOnAt;
  poweredOnAt = uptime === null ? null : Date.now() - uptime * MILLISECONDS_PER_SECOND;
  return before !== null && poweredOnAt !== null && Math.abs(poweredOnAt - before) > CLOCK_STEP_MS;
}
// Only the uptime counts the time in standby.
function suspendedSeconds() {
  const uptime = uptimeSeconds();
  try {
    return uptime === null ? null : Math.round(uptime - process.hrtime()[0]);
  } catch (e) {
    return null;
  }
}
// Unlike the time of day, this stands still in standby.
function monotonicMs() {
  try {
    const [seconds, nanoseconds] = process.hrtime();
    return seconds * MILLISECONDS_PER_SECOND + nanoseconds / NANOSECONDS_PER_MILLISECOND;
  } catch (e) {
    return Date.now();
  }
}
// Once, the TV ended both helpers at the same moment. The same number for both would mean that they share a process.
function processId() {
  try {
    return process.pid;
  } catch (e) {
    return undefined;
  }
}
function freeMemoryMb() {
  try {
    return Math.round(require("os").freemem() / BYTES_PER_MEGABYTE);
  } catch (e) {
    return null;
  }
}
const loadedAt = monotonicMs();
function runningMs() {
  return monotonicMs() - loadedAt;
}
function platformVersion() {
  if (platform === undefined) {
    try {
      platform = parseFloat(String(tizenHost?.systeminfo?.getCapability?.(PLATFORM_VERSION_KEY))) || 0;
    } catch (e) {
      platform = 0;
    }
  }
  return platform;
}
function usesStoreIds() {
  return platformVersion() >= STORE_VISIBILITY_PLATFORM;
}
function flushSession() {
  clearTimeout(sessionSave);
  sessionSave = undefined;
  if (watcherEnabled()) {
    session?.save({
      ...state,
      consoleUntil: consoleUntil,
      history: state.guard.history.slice(-SAVED_HISTORY_LIMIT),
      homeSignal: homeSignal.memory(),
      inMemory: Object.keys(state.running).filter(function (id) {
        return state.running[id];
      }),
      inputsOn: inputs.memory(),
      launcher: launcherView.memory(),
      tv: tvLog.memory(),
    });
  }
}
// The launcher waits for replies before it opens an app, so storage is written afterwards.
function saveSession() {
  if (session && sessionSave === undefined) {
    sessionSave = setTimeout(flushSession, SESSION_SAVE_DELAY_MS);
  }
}
function skipBootLaunch() {
  bootDone = true;
  clearTimeout(bootFallback);
  clearTimeout(bootTimer);
}
function byTime(a: TvCheckEntry, b: TvCheckEntry) {
  return a.at - b.at;
}
function isRestart(entry: TvCheckEntry | undefined) {
  return !!entry && (entry.kind === "start" || entry.kind === "restored");
}
// What happened before a restart belongs in the same list. A copy that takes over reads back its own lines too. Of many
// restarts in a row, the first and the last say enough. The TV has one every few minutes behind an app.
function restoreHistory(saved: readonly TvCheckEntry[]) {
  const recent = state.guard.history.filter(function (entry) {
    return !saved.some(function (known) {
      return known.at === entry.at && known.kind === entry.kind && known.detail === entry.detail;
    });
  });
  state.guard.history = saved
    .concat(recent)
    .sort(byTime)
    .filter(function (entry, index, all) {
      return !isRestart(all[index - 1]) || !isRestart(entry) || !isRestart(all[index + 1]);
    })
    .slice(-GUARD_HISTORY_LIMIT);
}
function inputEvent(name: string, key: string | null, reason?: string): ReportedEvent {
  return { name: name, data: { action: "hdmi", line: inputPort(key), reason: reason } };
}
function recordRestored() {
  const input = state.input;
  const carriedOn = HELPER_NAMES[role] + " carried on with ";
  if (input) {
    record("restored", carriedOn + (input.key || "an input"), inputEvent("service.ready", input.key));
  } else if (state.leaving) {
    record("restored", carriedOn + "Samsung Home", { name: "service.ready", data: { action: "leave" } });
  } else {
    record("restored", carriedOn + (state.watched || SELF), {
      name: "service.ready",
      data: { action: state.watched ? "watch" : "home", app_id: state.watched || SELF },
    });
  }
}
// Carry on where an earlier process stopped. What is on screen now wins over the saved app.
function restoreSession() {
  const uptime = uptimeSeconds();
  if (uptime !== null && uptime > RECENT_BOOT_SECONDS) {
    skipBootLaunch();
  }
  freshUntil = Date.now() + FRESH_SCREEN_MS;
  const saved = session?.restore();
  if (!saved) {
    return;
  }
  restoreHistory(saved.history);
  if (saved.current && !saved.slept) {
    tvLog.resume(saved.tv);
  }
  if (!state.apps.length) {
    state.apps = saved.apps.slice();
  }
  const name = saved.input?.key || saved.watched || "";
  homeSignal.resume(saved.current ? saved.homeSignal : { ...saved.homeSignal, hidden: [] }, name);
  // Standby or a power cut changes what is on screen, not what this TV can tell.
  launcherView.resume(saved.current && !saved.slept ? saved.launcher : { ...saved.launcher, pageShown: null });
  state.signalDrops = state.signalDrops || saved.signalDrops;
  consoleUntil = consoleUntil || (saved.current ? Math.min(saved.consoleUntil, Date.now() + HANDOVER_MS) : 0);
  if (!saved.current || launcherReported) {
    return;
  }
  skipBootLaunch();
  if (!saved.slept) {
    // Only a device that came on while no service was running can have taken the screen.
    if (saved.inputsOn) {
      inputs.resume(saved.inputsOn);
      freshUntil = 0;
    }
    startScreenUntil = awaitConsoleMs() === null ? 0 : Date.now() + COLD_SETTLE_MS;
  }
  // Otherwise an app that never stopped looks as if it was only just started.
  saved.inMemory.forEach(function (id) {
    state.running[id] = true;
    runningSince[id] = 0;
  });
  state.standby = saved.slept && !canLookQuickly();
  state.leaving = saved.leaving;
  state.input = saved.input && { ...saved.input, offSince: 0, openedAt: Date.now() };
  state.watched = saved.watched;
  state.seen = saved.seen;
  if (saved.slept) {
    watchedBeforeStandby = state.watched;
    forgetScreen();
    wake();
  }
  recordRestored();
  if (state.leaving || wokeAt) {
    return;
  }
  const epoch = state.epoch;
  restoring = true;
  cancelGuardScan = snapshot(function (result) {
    if (epoch !== state.epoch || !watcherEnabled()) {
      return;
    }
    restoring = false;
    state.running = result.running;
    if (result.visible) {
      state.watched = result.visible;
      state.seen = true;
    }
  });
}
// After standby the launcher is the start screen again, unless a device is still on or a known app
// turns out to be visible.
function forgetScreen() {
  const input = state.input;
  resetTracking();
  // Where the TV answers quickly, openAfterStandby() asks it about its devices at once.
  state.leaving = !!input?.key && (!canLookQuickly() || inputs.isReadable() === false);
  if (state.leaving && input) {
    input.offSince = 0;
    state.input = input;
  }
}
function beginSession() {
  if (sessionReady && watcherEnabled()) {
    restoreSession();
  }
}
function invalidate(reason: string) {
  state.epoch += 1;
  restoring = false;
  lookAgainAt = 0;
  // A stale scan stops asking the TV at once and gives `busy` back.
  abortScan?.();
  cancelGuardScan?.();
  cancelGuardScan = null;
  if (pending) {
    clearTimeout(pending.timer);
    record("cancelled", reason);
  }
  pending = null;
  state.guard.pending = null;
}
// Call whenever state.watched changes: what we learned about the previous app doesn't carry over.
function resetWatchedTiming() {
  nextApp = null;
  nextAppsLeft = null;
  state.watchedHiddenSince = 0;
  state.watchedRan = false;
  state.watchedStoppedSince = 0;
}
function resetHiddenTiming() {
  state.hiddenSince = 0;
  state.watchedHiddenSince = 0;
  state.watchedStoppedSince = 0;
  state.selfVisible = null;
  state.watchAt = Date.now();
}
function resetTracking() {
  bootHeld = false;
  state.watched = null;
  state.seen = false;
  state.input = null;
  resetWatchedTiming();
  resetHiddenTiming();
}

const art = createArtMode({
  onChange: function (value, reason) {
    const previous = state.guard.artMode;
    state.guard.artMode = value;
    if (value !== "off" || previous !== "off") {
      invalidate("Art status: " + value);
      if (value !== previous) {
        resetHiddenTiming();
        record("art-status", value);
      }
    }
    if (value !== "off") {
      block("Art status: " + value + " (" + reason + ")");
    }
  },
});

// Just after standby the TV is still slow.
function isWaking() {
  return Date.now() < wakingUntil;
}
function replyMs() {
  return isWaking() ? WAKING_REPLY_MS : API_REQUEST_TIMEOUT_MS;
}
// The first seconds after somebody switched the TV on.
function isSettling() {
  return canLookQuickly() && Date.now() - switchedOnAt < WAKE_SETTLE_MS;
}
function get(path: string, cb: (value: ApiReply | null, unavailable: boolean) => void): () => void {
  let settled = false;
  let req: ClientRequest | null = null;
  const timer = setTimeout(function () {
    finish(null, false);
    if (req) {
      req?.destroy();
    }
  }, replyMs());
  function finish(value: ApiReply | null, unavailable: boolean) {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timer);
    cb(value, unavailable);
  }
  try {
    // A new connection per request: the TV closes the socket after each reply without sending
    // "Connection: close", so a reused keep-alive socket fails with "socket hang up".
    const options = {
      host: LOOPBACK_HOST,
      port: SAMSUNG_API_PORT,
      path: path,
      agent: false,
      headers: { Connection: "close" },
    };
    req = http.get(options, function (res) {
      let body = "";
      res.on("data", function (chunk: string | Buffer) {
        body += chunk.toString();
        if (body.length > MAX_API_REPLY_CHARACTERS) {
          finish(null, false);
          req?.destroy();
        }
      });
      res.on("error", function () {
        finish(null, false);
      });
      res.on("end", function () {
        if (res.statusCode === HTTP_STATUS.notFound) {
          finish(null, true);
          return;
        }
        if (res.statusCode !== HTTP_STATUS.ok) {
          finish(null, false);
          return;
        }
        finish(parseObject(body), false); // Invalid data blocks a relaunch.
      });
    });
    req.on("error", function () {
      finish(null, false);
    });
  } catch (e) {
    finish(null, false);
  }
  // Drops the request without calling back.
  return function () {
    if (settled) {
      return;
    }
    settled = true;
    clearTimeout(timer);
    req?.destroy();
  };
}
// The TV's API closes an app on DELETE. On a real U8000H, that leaves the launcher's helpers alone.
function closeLauncher() {
  const app = state.watched;
  let answered = false;
  function done(status?: number) {
    if (answered) {
      return;
    }
    answered = true;
    const closed = status === HTTP_STATUS.ok;
    pageRuns = pageRuns && !closed;
    record("closed", (closed ? "closed" : "the TV did not close") + " the launcher behind " + app, {
      name: "app.visibility",
      data: { action: "leave", app_id: SELF, status: closed ? "confirmed" : "failed", reason: "off", code: status },
    });
  }
  try {
    const req = http.request(
      {
        host: LOOPBACK_HOST,
        port: SAMSUNG_API_PORT,
        path: SAMSUNG_APPLICATIONS_PATH + encodeURIComponent(SELF),
        method: "DELETE",
        agent: false,
        headers: { Connection: "close" },
      },
      function (res) {
        res.resume();
        done(res.statusCode);
      },
    );
    req.on("error", function () {
      done();
    });
    req.setTimeout(API_REQUEST_TIMEOUT_MS, function () {
      req.destroy();
    });
    req.end();
  } catch (e) {
    done();
  }
}
function isFollowed(id: string) {
  return id === SELF || id === state.watched || (SAMSUNG_HOME_IDS as readonly string[]).indexOf(id) >= 0;
}
function appStatus(id: string, cb: (value: AppStatus | null, unavailable: boolean) => void): () => void {
  const askedAt = Date.now();
  return get(SAMSUNG_APPLICATIONS_PATH + encodeURIComponent(id), function (value, unavailable) {
    const status = isAppStatus(value) ? value : null;
    if (status && id === SELF) {
      pageRuns = status.running;
      const isLost = !pageRuns && !launchingSince && askedAt - state.lastLaunch >= PAGE_LOST_MS;
      pageStartsSince = isLost ? 0 : pageStartsSince;
    }
    if (unavailable && usesStoreIds() && !STORE_ID.test(id)) {
      unknownIds[id] = true;
    }
    tvLog.app(id, status, unavailable, Date.now() - askedAt, isFollowed(id));
    if (status?.visible && id !== SELF && (SAMSUNG_HOME_IDS as readonly string[]).indexOf(id) < 0) {
      launcherView.hearPage(false);
    }
    cb(status, unavailable);
  });
}
function powerStateOf(info: ApiReply | null) {
  const power = object(info?.device)?.PowerState;
  if (info) {
    tvLog.power(power);
  }
  return power;
}
function noteStatus(id: string, status: AppStatus) {
  if (status.visible) {
    reportedVisible[id] = true;
    state.standby = false;
  }
  if (!status.running) {
    runningSince[id] = NOT_RUNNING;
  } else if (status.visible) {
    runningSince[id] = 0;
  } else if (runningSince[id] === undefined || runningSince[id] === NOT_RUNNING) {
    runningSince[id] = Date.now();
  }
}
// Requests go out MAX_PARALLEL_STATUS_REQUESTS at a time, each with its own timeout, so a scan
// gets one request timeout per batch. Direct status checks keep SCAN_WATCHDOG_MS.
function inventoryDeadline(count: number) {
  return Math.max(1, Math.ceil(count / MAX_PARALLEL_STATUS_REQUESTS)) * replyMs();
}
// A Frame relaunch runs two fresh Art reads around the recheck: the launcher status, the watched
// app's status when there is one, the batched inventory (when any apps are registered) and the
// power check. Each step keeps its own timeout, so the guard is the sum of them rather than a
// fixed number that a long inventory would outrun.
function guardDeadline(watched: string | null) {
  const inventory = state.apps.length ? inventoryDeadline(state.apps.length) : 0;
  return 2 * ART_FRESH_TIMEOUT_MS + (watched ? 3 : 2) * API_REQUEST_TIMEOUT_MS + inventory;
}
// Returns a function that cancels the scan: no more requests start, open ones are destroyed and
// `cb` is not called. A scan that reaches its deadline is cancelled the same way, then reported
// as incomplete.
function snapshot(cb: (value: AppSnapshot) => void, options: SnapshotOptions = {}): () => void {
  const { limitMs, parallel = MAX_PARALLEL_STATUS_REQUESTS } = options;
  const ids = (options.ids || state.apps).filter(function (id) {
    return !unknownIds[id];
  });
  const result: AppSnapshot = { answered: {}, running: {}, visible: null, complete: true };
  function report() {
    cb({
      answered: Object.assign({}, result.answered),
      running: Object.assign({}, result.running),
      visible: result.visible,
      complete: result.complete,
      timedOut: result.timedOut,
    });
  }
  if (!ids.length) {
    report();
    return function () {};
  }
  const startedAt = Date.now();
  const aborts: (() => void)[] = [];
  let left = ids.length;
  let active = 0;
  let index = 0;
  let over = false;
  function stop() {
    over = true;
    clearTimeout(deadline);
    // Answered requests are already settled, so only the open ones are destroyed.
    aborts.forEach(function (abort) {
      abort();
    });
  }
  function settle() {
    while (!over && active < parallel && index < ids.length) {
      const id = ids[index];
      index += 1;
      request(id);
    }
    if (!over && !left) {
      stop();
      report();
    }
  }
  function request(id: string) {
    active += 1;
    const abort = appStatus(id, function (value, unavailable) {
      active -= 1;
      left -= 1;
      if (value || unavailable) {
        result.answered[id] = true;
      } else {
        result.complete = false;
      }
      result.running[id] = !!(value && value.running);
      if (value) {
        noteStatus(id, value);
      }
      if (value && value.visible) {
        result.visible = id;
      }
      settle();
    });
    aborts.push(abort);
  }
  const deadline = setTimeout(
    function () {
      if (over) {
        return;
      }
      result.complete = false;
      result.timedOut = true;
      const tookMs = Date.now() - startedAt;
      const answered = ids.length - left;
      if (!limitMs) {
        record(
          "scan-timeout",
          "app inventory timed out after " + tookMs + " ms, " + answered + " of " + ids.length + " answered",
          {
            name: "watcher.checking",
            data: { action: "list", status: "failed", code: tookMs, line: answered, column: ids.length },
          },
        );
      }
      stop();
      report();
    },
    limitMs || inventoryDeadline(ids.length),
  );
  settle();
  return stop;
}
function reportsVisibility(id: string) {
  return !isFrame() && (!!reportedVisible[id] || (usesStoreIds() && STORE_ID.test(id)));
}
// An app that reports its visibility has just started and is not on screen yet. Samsung Home also
// starts apps such as YouTube in the background as it opens, and those never come on screen.
function startingApp(result: AppSnapshot, ids: readonly string[] = Object.keys(result.running)) {
  const starting = ids.filter(function (id) {
    return result.running[id] && reportsVisibility(id) && Date.now() - (runningSince[id] || 0) < APP_START_GRACE_MS;
  });
  return result.visible ? null : starting[0] || null;
}
// Right after something came on screen, a loading app or a busy TV can keep back what it is.
function isUndecided(result: AppSnapshot, since: number) {
  const unsure = !!startingApp(result) || (!isFrame() && usesStoreIds() && !result.complete);
  return unsure && Date.now() - since < (isWaking() ? WAKE_PATIENCE_MS : APP_START_GRACE_MS);
}
// With visibleOnly, an app that only started running does not count.
function standAside(result: AppSnapshot, knownApp?: string | null, visibleOnly = false) {
  let id = result.visible;
  if (!id && !visibleOnly) {
    for (const key in result.running) {
      if (key !== knownApp && result.running[key] && !state.running[key] && !reportsVisibility(key)) {
        id = key;
        break;
      }
    }
  }
  // A scan of some apps says nothing about the others.
  state.running = Object.assign({}, state.running, result.running);
  if (!id) {
    return false;
  }
  invalidate("another app is active");
  stopWaking();
  record("aside", "left alone: " + id + " was opened elsewhere", {
    name: "watcher.blocked",
    data: { app_id: id, reason: "another app is active" },
  });
  state.watched = id;
  state.seen = result.visible === id;
  watchedSince = Date.now();
  resetWatchedTiming();
  state.last = "stand aside: " + id;
  return true;
}
function isFrame() {
  return state.guard.capability === "frame";
}
function hiddenGrace() {
  return isFrame() ? FRAME_HIDDEN_GRACE_MS : HIDDEN_GRACE_MS;
}
function watchedHiddenGrace() {
  if (isFrame()) {
    return FRAME_HIDDEN_GRACE_MS;
  }
  return usesStoreIds() && Date.now() - watchedSince < NEW_APP_MS ? NEW_APP_HIDDEN_GRACE_MS : WATCHED_HIDDEN_GRACE_MS;
}
// A second launch would make the page load from the beginning, because it has not finished loading.
function isPageStarting() {
  return !!pageStartsSince && !shownSinceReturn && Date.now() - pageStartsSince < PAGE_START_MS;
}
function launchNow(why: string) {
  if (!watcherEnabled() || state.leaving) {
    return;
  }
  // A second launch that comes in late can cover an app that somebody opened meanwhile.
  const launching = Date.now() - launchingSince < LAUNCH_PATIENCE_MS;
  if (isPageStarting() || launching || Date.now() - state.lastLaunch < LAUNCH_COOLDOWN_MS) {
    return;
  }
  commitLaunch(why);
}
function commitLaunch(why: string) {
  stopWaking();
  state.lastLaunch = Date.now();
  bootHeld = false;
  if (coldStart || !pageRuns) {
    // The TV has to start the page before it can show the launcher.
    coldStart = false;
    pageRuns = false;
    pageStartsSince = state.lastLaunch;
  }
  state.watched = null;
  state.seen = false;
  state.guard.lastBlocked = null;
  state.guard.launchCalls += 1;
  shownSinceReturn = false;
  record("launch", why, LAUNCH_EVENTS[why]);
  launchingSince = state.lastLaunch;
  const freeMb = freeMemoryMb() ?? undefined;
  function refused(e: unknown) {
    launchingSince = 0;
    pageStartsSince = 0;
    record("refused", "the TV refused to open the launcher: " + errorMessage(e), {
      name: "app.launch_failed",
      data: { action: "home", app_id: SELF, error: object(e)?.name, message: errorMessage(e) },
    });
  }
  giveBack();
  try {
    tizen.application.launch(
      SELF,
      function () {
        launchingSince = 0;
        state.lastLaunch = Date.now(); // what the TV said about the screen until now is out of date
        state.last = "relaunched: " + why;
        diagnostics.record("app.launch_accepted", { action: "home", app_id: SELF, line: freeMb });
      },
      function (e?: { message?: string } | null) {
        state.last = "relaunch failed: " + (e && e.message);
        refused(e);
      },
    );
  } catch (e) {
    state.last = "relaunch threw: " + errorMessage(e);
    refused(e);
  }
}
// The input that is on screen now, as far as the TV lets us tell. Only called when something hid
// the launcher or a watched app and no known app is visible. That is usually Samsung Home.
function inputOnScreen(launcherCovered: boolean, homeOpen: boolean | null): { readonly key: string | null } | null {
  const now = Date.now();
  const key = inputs.turnedOnWithin(INPUT_TAKEOVER_MS) || (now < freshUntil ? inputs.consoleOn() : null);
  if (key) {
    return { key };
  }
  if (homeOpen || (launcherCovered && !shownSinceReturn)) {
    return null;
  }
  // An input picked in Samsung's Source menu looks the same as Samsung Home. When the launcher is
  // covered again right after it came back, somebody means it.
  returns = returns.filter(function (at) {
    return now - at <= REPEATED_COVER_MS;
  });
  const limit = inputs.consoleOn() ? REPEATED_COVERS_CONSOLE : REPEATED_COVERS;
  const wanted = launcherCovered && returns.length >= limit;
  return homeOpen === false || wanted ? { key: inputs.likelyOn() } : null;
}
function openInput(key: string | null, reason: string, live = false, isOn = false) {
  const seenOn = !!key && (isOn || inputs.isOn(key) === true);
  noteBack(key, seenOn);
  invalidate(reason);
  resetTracking();
  stopWaking();
  state.standby = false;
  state.leaving = true;
  state.input = { key, seenOn, offSince: 0, openedAt: Date.now() };
  inputAppSeen = null;
  homeSignal.begin(key || "");
  const name = live ? "Live TV" : key || "an input";
  if (reason === OPENED_HERE) {
    record("input", "opened " + name, {
      name: "handoff.accepted",
      data: { action: live ? "live_tv" : "hdmi", line: inputPort(key), reason: "app launch requested" },
    });
  } else {
    record("input", "left alone: " + name + " took the screen", inputEvent("handoff.accepted", key, reason));
  }
}
// The launcher page asked the TV what it is set to.
function hearInput(input: unknown) {
  const said = input === LIVE_TV_INPUT || (typeof input === "string" && HDMI_INPUT.test(input)) ? String(input) : null;
  if (said && said !== reportedInput) {
    record("tv", "the TV is set to " + said, {
      name: "watcher.capability",
      data: { action: said === LIVE_TV_INPUT ? "live_tv" : "hdmi", line: inputPort(said), status: "accepted" },
    });
  }
  reportedInput = said;
}
function closeInput(reason: string) {
  const key = state.input?.key || null;
  lastOff = key && reason === DEVICE_OFF ? { key: key, at: Date.now() } : null;
  invalidate(reason);
  state.leaving = false;
  resetTracking();
  record(
    "input-closed",
    "done with " + (key || "the input") + ", " + reason,
    inputEvent("watcher.unwatched", key, reason === DEVICE_OFF ? "off" : reason),
  );
}
// The apps that can have come on screen since the last scan. Without one, that is any of them.
function appsToRecheck() {
  const running = state.apps.filter(function (id) {
    return state.running[id] && id !== state.watched;
  });
  return Object.keys(state.running).length ? running : state.apps;
}
function hasRemoteButton(id: string) {
  return !!REMOTE_BUTTON_APPS[id];
}
// The other apps, those most likely to be opened first.
function likelyApps(except: string) {
  function rank(id: string) {
    if (hasRemoteButton(id)) {
      return 0;
    }
    return state.running[id] || reportedVisible[id] ? 1 : 2;
  }
  const others = state.apps.filter(function (id) {
    return id !== except;
  });
  return [0, 1, 2].reduce<string[]>(function (sorted, wanted) {
    return sorted.concat(
      others.filter(function (id) {
        return rank(id) === wanted;
      }),
    );
  }, []);
}
// What can come on screen without the launcher: an app with a button on the remote, or one that still runs.
function canOpenAlone(id: string) {
  return hasRemoteButton(id) || !!state.running[id];
}
// Just after standby, only an app opened with its button or the one that was on screen before. After a
// power-on it can be any app, so each is asked about once, and then only what runs.
function appsAfterStandby() {
  const likely = state.apps.filter(function (id) {
    return hasRemoteButton(id) || id === watchedBeforeStandby || (coldStart && !!state.running[id]);
  });
  return likely.concat(
    unasked.filter(function (id) {
      return likely.indexOf(id) < 0;
    }),
  );
}
function afterStandby(): SnapshotOptions {
  return { ids: appsAfterStandby(), limitMs: WAKING_REPLY_MS, parallel: MAX_PARALLEL_AFTER_STANDBY };
}
// Come back to the launcher, unless an app or a device has taken the screen or the TV is off. The last
// scan can be seconds old on a busy TV, so apps that are running get one more look.
function reclaim(why: string, done: () => void, launch: (why: string) => void = launchSelf) {
  const epoch = state.epoch;
  const launcherCovered = !state.watched;
  const coveredSince = launcherCovered ? state.hiddenSince : state.watchedHiddenSince;
  let power: unknown;
  let apps: AppSnapshot | null = null;
  let questions = isFrame() ? 2 : 3;
  function answered() {
    questions -= 1;
    if (!questions) {
      homeSignal.look(decide);
    }
  }
  function decide(homeOpen: boolean | null) {
    if (epoch === state.epoch && watcherEnabled() && !state.leaving) {
      if (power !== undefined && power !== "on") {
        block("TV power state unavailable or not on");
        enterStandby();
      } else if (!apps) {
        comeBack(why, launch, launcherCovered, inputOnScreen(launcherCovered, homeOpen));
      } else if (!standAside(apps, state.watched, true) && (homeOpen || !isUndecided(apps, coveredSince))) {
        comeBack(why, launch, launcherCovered, inputOnScreen(launcherCovered, homeOpen));
      }
    }
    done();
  }
  if (!isFrame()) {
    snapshot(
      function (result) {
        apps = result;
        answered();
      },
      { ids: appsToRecheck(), limitMs: isWaking() ? WAKING_REPLY_MS : LAST_LOOK_MS },
    );
  }
  inputs.refresh(answered);
  get(SAMSUNG_INFO_PATH, function (info) {
    power = powerStateOf(info);
    answered();
  });
}
// Somebody can open an app with its button while the launcher is on its way. The TV then shows that app until the
// launcher covers it. So look for that. A launcher that is still starting is closed again, and after one that has come
// up, the app is opened again.
function giveBack() {
  if (!canLookQuickly()) {
    return;
  }
  const number = ++giveBackNumber;
  const buttonApps = state.apps.filter(hasRemoteButton);
  let until = 0;
  let found: VisibleApp | null = null;
  let closing = false;
  function ask(ids: readonly string[], answered: (result: AppSnapshot) => void) {
    snapshot(
      function (result) {
        if (number === giveBackNumber) {
          answered(result);
        }
      },
      { ids: ids, limitMs: GIVE_BACK_MS, parallel: ids.length },
    );
  }
  function lookLater() {
    setTimeout(look, isPageStarting() ? PAGE_START_POLL_MS : GIVE_BACK_POLL_MS);
  }
  function look() {
    if (!until || isPageStarting()) {
      until = Date.now() + GIVE_BACK_MS;
    }
    if (number !== giveBackNumber || !watcherEnabled() || Date.now() >= until) {
      return;
    }
    if (!found) {
      if (!shownSinceReturn) {
        ask(buttonApps, findApp);
      }
      return;
    }
    if (shownSinceReturn) {
      openAgain(found.visible);
      return;
    }
    if (closing) {
      ask([SELF, found.visible], checkClosed);
      return;
    }
    if (isPageStarting() && pageRuns) {
      closing = standAside(found, null, true);
      closeLauncher();
    }
    setTimeout(look, GIVE_BACK_POLL_MS);
  }
  function findApp(result: AppSnapshot) {
    if (hasVisibleApp(result)) {
      found = result;
      look();
    } else {
      lookLater();
    }
  }
  // Closing a launcher that has just come up can leave Samsung's Home or an input on screen instead of the app.
  function checkClosed(result: AppSnapshot) {
    const isClosed = result.answered[SELF] && !result.running[SELF];
    pageStartsSince = isClosed ? 0 : pageStartsSince;
    if (!isClosed && result.visible !== SELF) {
      lookLater();
    } else if (found && result.visible !== found.visible) {
      openAgain(found.visible);
    }
  }
  look();
}
function openAgain(id: string) {
  const appId = REMOTE_BUTTON_APPS[id];
  if (!appId) {
    return;
  }
  giveBackNumber += 1;
  invalidate("app launch requested");
  resetTracking();
  state.watched = id;
  state.watchAt = Date.now();
  watchedSince = state.watchAt;
  tvLog.forget(id);
  record("returned", "gave the screen back to " + id, {
    name: "handoff.accepted",
    data: { action: "watch", app_id: id },
  });
  tizen.application.launch(
    appId,
    function () {},
    function () {},
  );
  saveSession();
}
// This TV can say what is on screen, so after standby a few questions are enough.
function canLookQuickly() {
  return usesStoreIds() && !isFrame();
}
function wake(everyApp: readonly string[] = []) {
  if (!canLookQuickly()) {
    return;
  }
  coldStart = everyApp.length > 0;
  unasked = everyApp;
  wokeAt = Date.now();
  wakingUntil = wokeAt + WAKING_MS;
  bootUntil = coldStart ? wokeAt + WAKE_LOOK_DELAY_MS : 0;
  inputs.postpone(); // a reading can hold up this process for seconds now, and the launcher opens either way
}
// The TV starts this service up to a minute after a power-on. People do not wait for that.
function wakeAfterPowerOn() {
  if (!state.apps.length) {
    state.apps = Object.keys(REMOTE_BUTTON_APPS);
  }
  invalidate(TV_ON);
  wake(likelyApps(""));
}
function stopWaking() {
  wokeAt = 0;
}
function noteStandby() {
  if (!state.standby) {
    standbySince = Date.now();
  }
  state.standby = true;
}
// The TV was switched off. The launcher opens as soon as it is on again.
function enterStandby() {
  noteStandby();
  wake();
  lookAgainAt = Date.now() + (canLookQuickly() ? STANDBY_SOON_POLL_MS : WAKE_POWER_POLL_MS);
}
// For the launcher page: for how much longer a console that is on gets the screen.
function awaitConsoleMs() {
  const left = consoleUntil - Date.now();
  return left > 0 ? left : null;
}
// A console switches the TV on, but not always to its own input. A U8000H from 2026 can stay on its empty antenna
// input. Nothing says which one is on screen, and only the launcher page can change it. So the launcher opens first.
function needsLauncher(key: string | null) {
  return !!key && Date.now() < startScreenUntil && inputs.isConsole(key);
}
// For this long, the launcher page gives the screen to a console that is on, or that comes on.
function expectConsole(ms: number, delayMs = 0) {
  consoleUntil = Date.now() + ms;
  consoleDelayMs = delayMs;
}
// Nothing may open while the TV is off, so only its power counts until it is on.
function waitForPower() {
  const number = ++scanNumber;
  let cancelLook = function () {};
  function finish() {
    cancelLook();
    if (abortScan === finish) {
      abortScan = null;
    }
    if (number === scanNumber) {
      busy = false;
    }
  }
  busy = true;
  abortScan = finish;
  cancelLook = get(SAMSUNG_INFO_PATH, function (info) {
    finish();
    if (powerStateOf(info) === "on") {
      state.standby = false;
      inputs.forget();
      freshUntil = Date.now() + FRESH_SCREEN_MS;
      wake();
      openAfterStandby("on");
    } else {
      lookAgainAt = Date.now() + (Date.now() - standbySince < STANDBY_SOON_MS ? STANDBY_SOON_POLL_MS : STANDBY_POLL_MS);
    }
  });
}
// The TV starts apps of its own as it wakes up. Which ones and when is only known from logs like this.
function noteBackgroundApps(apps: AppSnapshot) {
  Object.keys(apps.running).forEach(function (id) {
    if (apps.running[id] && id !== apps.visible) {
      const forMs = Date.now() - (runningSince[id] || Date.now());
      record("wake", id + " runs in the background", {
        name: "watcher.checking",
        data: {
          action: "watch",
          app_id: id,
          status: "unconfirmed",
          line: Object.keys(REMOTE_BUTTON_APPS).indexOf(id) + 1,
          code: Math.min(forMs, WAKING_MS),
        },
      });
    }
  });
}
// After standby the TV shows its own screen, adverts included, until the launcher is back, and it answers slowly.
// Only one answer is worth waiting for: that somebody switched it on. What is on screen counts if the TV says so by
// then. An app that is opened later comes up over the launcher anyway, and the launcher page looks after a console.
function openAfterStandby(known?: "on") {
  const epoch = state.epoch;
  const number = ++scanNumber;
  const startedAt = Date.now();
  const aborts: (() => void)[] = [];
  const apps: AppSnapshot = { answered: {}, running: {}, visible: null, complete: true };
  let finished = false;
  let launcher: AppStatus | null = null;
  let power: unknown = known;
  let questions = 0;
  let appsRead = false;
  let appsTimer: ServiceTimer | undefined;
  let nextQuestion: ServiceTimer | undefined;
  function finish() {
    if (finished) {
      return;
    }
    finished = true;
    clearTimeout(nextQuestion);
    clearTimeout(appsTimer);
    aborts.forEach(function (abort) {
      abort();
    });
    if (abortScan === finish) {
      abortScan = null;
    }
    if (number === scanNumber) {
      busy = false;
    }
  }
  function askPower() {
    if (finished || power === "on") {
      return;
    }
    if (Date.now() - startedAt >= WAKE_PATIENCE_MS) {
      finish(); // the next poll starts again
      return;
    }
    const question = ++questions;
    const askedAt = Date.now();
    aborts.push(
      get(SAMSUNG_INFO_PATH, function (info) {
        if (finished || power === "on") {
          return;
        }
        if (!info) {
          clearTimeout(nextQuestion);
          nextQuestion = setTimeout(askPower, WAKE_RETRY_MS);
          return;
        }
        power = powerStateOf(info);
        if (power === "on") {
          const tookMs = Date.now() - askedAt;
          record("wake", "the TV says it is on, question " + question + " took " + tookMs + " ms", {
            name: "watcher.checking",
            data: { action: "status", status: "ok", line: question, code: tookMs },
          });
          awaitApps();
        } else {
          clearTimeout(nextQuestion);
          nextQuestion = setTimeout(askPower, WAKE_POWER_OFF_POLL_MS);
        }
        decide();
      }),
    );
    nextQuestion = setTimeout(askPower, WAKE_POWER_POLL_MS);
  }
  function awaitApps() {
    appsTimer = setTimeout(function () {
      appsRead = true;
      decide();
    }, WAKE_APPS_MS);
  }
  function decide() {
    if (finished || power === undefined) {
      return;
    }
    if (power !== "on") {
      // The TV also wakes up for itself. Nothing may open until somebody switches it on.
      block("TV power state unavailable or not on");
      noteStandby();
      return;
    }
    state.standby = false;
    if (!appsRead) {
      return;
    }
    finish();
    if (epoch !== state.epoch || !watcherEnabled() || state.leaving) {
      return;
    }
    switchedOnAt = Date.now();
    startScreenUntil = switchedOnAt + WAKE_SETTLE_MS;
    expectConsole(HANDOVER_MS);
    ownScreenSeen = false;
    noteBackgroundApps(apps);
    if (launcher?.visible || standAside(apps, null, true)) {
      stopWaking();
      return;
    }
    state.watchAt = switchedOnAt;
    state.snapAt = switchedOnAt;
    comeBack(TV_ON, launchNow, true, inputOnScreen(true, null));
  }
  busy = true;
  abortScan = finish;
  if (known) {
    awaitApps();
  }
  askPower();
  aborts.push(
    appStatus(SELF, function (me, unavailable) {
      launcher = launcherView.judge(me, unavailable);
    }),
  );
  appsAfterStandby().forEach(function (id) {
    if (unknownIds[id]) {
      return;
    }
    aborts.push(
      appStatus(id, function (status) {
        if (status) {
          noteStatus(id, status);
          apps.running[id] = status.running;
          apps.visible = status.visible ? id : apps.visible;
        }
      }),
    );
  });
}
// The TV starts this service up to a minute after a power-on, so any app can be on screen or on its way by then.
function openAfterPowerOn() {
  const epoch = state.epoch;
  const number = ++scanNumber;
  const ids = appsAfterStandby();
  const aborts: (() => void)[] = [];
  let finished = false;
  let apps: AppSnapshot | null = null;
  let launcher: AppStatus | null = null;
  let power: unknown;
  let questions = 3;
  function finish() {
    if (finished) {
      return;
    }
    finished = true;
    aborts.forEach(function (abort) {
      abort();
    });
    if (abortScan === finish) {
      abortScan = null;
    }
    if (number === scanNumber) {
      busy = false;
    }
  }
  function answered() {
    questions -= 1;
    if (questions || finished) {
      return;
    }
    finish();
    if (apps && epoch === state.epoch && watcherEnabled() && !state.leaving) {
      decide(apps);
    }
  }
  function decide(result: AppSnapshot) {
    if (power !== "on") {
      // Without an answer it is asked again.
      if (power !== undefined) {
        block("TV power state unavailable or not on");
        noteStandby();
      }
      lookAgainAt = Date.now() + WAKE_RETRY_MS;
      return;
    }
    // The launcher is only there once its page has said so, whatever the TV says.
    if ((launcher?.visible && launcherReported) || standAside(result, null, true)) {
      stopWaking();
      return;
    }
    const everyApp = unasked.length > 0;
    unasked = unasked.filter(function (id) {
      return !result.answered[id] && !unknownIds[id];
    });
    // Asked again as a whole: an answer from a few seconds ago says little about now.
    const unsure = !!startingApp(result, ids) || !result.complete || everyApp;
    if (unsure && Date.now() - wokeAt < COLD_PATIENCE_MS) {
      lookAgainAt = everyApp ? 0 : Date.now() + WAKE_RETRY_MS;
      return;
    }
    state.watchAt = Date.now();
    state.snapAt = Date.now();
    startScreenUntil = Date.now() + COLD_SETTLE_MS;
    expectConsole(HANDOVER_MS);
    comeBack(TV_ON, launchNow, true, inputOnScreen(true, null));
  }
  busy = true;
  abortScan = finish;
  aborts.push(
    appStatus(SELF, function (me, unavailable) {
      launcher = launcherView.judge(me, unavailable);
      answered();
    }),
    get(SAMSUNG_INFO_PATH, function (info) {
      power = powerStateOf(info);
      answered();
    }),
    snapshot(
      function (result) {
        apps = result;
        answered();
      },
      { ids: ids, limitMs: WAKING_REPLY_MS, parallel: MAX_PARALLEL_AFTER_STANDBY },
    ),
  );
}
function comeBack(
  why: string,
  launch: (why: string) => void,
  launcherCovered: boolean,
  input: { readonly key: string | null } | null,
) {
  if (input && needsLauncher(input.key)) {
    record("console", (input.key || "") + " switched the TV on, so the launcher puts it on screen", {
      name: "watcher.checking",
      data: { action: "hdmi", line: inputPort(input.key), status: "unconfirmed" },
    });
    expectConsole(Math.max(consoleUntil - Date.now(), HANDOVER_AGAIN_MS));
  } else if (input) {
    openInput(input.key, "another app is active");
    state.last = "stand aside: " + (input.key || "external input");
    saveSession();
    return;
  }
  const again = !shownSinceReturn;
  launch(why);
  saveSession();
  // Samsung's own start screens can cover the launcher a few times after power-on.
  if (launcherCovered && !again && !shownSinceReturn && Date.now() >= freshUntil) {
    returns.push(Date.now());
  }
}
// Open the launcher once at boot on non-Frame TVs. Frame TVs leave this to the guarded
// watcher, so a Frame booting into Art Mode stays there. If the type never resolves, launch
// anyway: a TV that boots to Samsung Home is worse than a rare Art interruption. Neither may
// cover an app the launcher has opened, so the fallback is held until that app leaves the screen.
function bootLaunch() {
  if (bootDone || !watcherEnabled() || state.leaving) {
    return;
  }
  bootDone = true;
  clearTimeout(bootFallback);
  const open = function () {
    if (!watcherEnabled() || state.leaving) {
      return;
    }
    if (!sessionReady) {
      bootTimer = setTimeout(open, BOOT_SESSION_RETRY_MS);
    } else if (state.guard.capability === "unknown") {
      if (state.watched) {
        bootHeld = true;
      } else {
        reclaim("boot (TV type unknown)", function () {}, launchNow);
      }
    } else if (!isFrame() && !state.watched) {
      if (canLookQuickly()) {
        wakeAfterPowerOn();
      } else {
        reclaim("boot", function () {});
      }
    }
  };
  bootTimer = setTimeout(open, canLookQuickly() ? 0 : Math.max(0, bootUntil - Date.now()));
}
function permitted() {
  if (!watcherEnabled()) {
    block("Native Home or handoff mode");
    return false;
  }
  if (state.guard.capability === "non-frame" || state.guard.capability === "not-advertised") {
    return true;
  }
  if (state.guard.capability !== "frame") {
    if (bootHeld) {
      return true;
    }
    block("TV capability unknown");
    return false;
  }
  if (state.guard.artMode !== "off") {
    block("Art status: " + state.guard.artMode);
    return false;
  }
  return true;
}
function freshOff(cb: (value: ArtModeStatus) => void) {
  if (state.guard.capability === "non-frame" || state.guard.capability === "not-advertised") {
    cb("off");
    return;
  }
  if (state.guard.capability !== "frame") {
    cb("unknown");
    return;
  }
  art.fresh(cb);
}
function current(candidate: LaunchCandidate) {
  return (
    watcherEnabled() &&
    !state.leaving &&
    pending === candidate &&
    candidate.epoch === state.epoch &&
    candidate.watched === state.watched
  );
}
function cancel(candidate: LaunchCandidate, reason: string) {
  if (pending !== candidate) {
    return;
  }
  block(reason);
  invalidate(reason);
}
function recheck(candidate: LaunchCandidate, cb: () => void) {
  function ready() {
    if (state.guard.capability !== "frame") {
      cb();
      return;
    }
    get(SAMSUNG_INFO_PATH, function (info) {
      if (!current(candidate)) {
        return;
      }
      if (!info || object(info.device)?.PowerState !== "on") {
        cancel(candidate, "TV power state unavailable or not on");
        return;
      }
      cb();
    });
  }
  appStatus(SELF, function (me) {
    if (!current(candidate)) {
      return;
    }
    if (!me || me.visible) {
      cancel(candidate, "launcher visible or status unavailable");
      return;
    }
    if (candidate.watched) {
      appStatus(candidate.watched, function (watched) {
        if (!current(candidate)) {
          return;
        }
        if (!watched || watched.visible || !state.seen) {
          cancel(candidate, "watched app visible or status unavailable");
          return;
        }
        // Also check other apps: a cast can start while a watched app closes.
        cancelGuardScan = snapshot(function (result) {
          if (!current(candidate)) {
            return;
          }
          if (!result.complete) {
            cancel(candidate, "app inventory unavailable");
            return;
          }
          if (standAside(result, candidate.watched, true)) {
            return;
          }
          ready();
        });
      });
    } else {
      cancelGuardScan = snapshot(function (result) {
        if (!current(candidate)) {
          return;
        }
        if (!result.complete) {
          cancel(candidate, "app inventory unavailable");
          return;
        }
        if (standAside(result)) {
          return;
        }
        ready();
      });
    }
  });
}
function launchSelf(why: string) {
  if (pending || state.leaving || stopped || !permitted()) {
    return;
  }
  if (!isFrame()) {
    launchNow(why);
    return;
  }
  if (Date.now() - state.lastLaunch < LAUNCH_COOLDOWN_MS) {
    return;
  }
  const candidate: LaunchCandidate = { epoch: state.epoch, watched: state.watched, reason: why, timer: undefined };
  pending = candidate;
  state.guard.pending = { reason: why, at: Date.now() };
  record("checking", why);
  candidate.timer = setTimeout(function () {
    cancel(candidate, "guard deadline");
  }, guardDeadline(candidate.watched));
  // First read protects the app checks; a second read authorizes the launch itself.
  freshOff(function (value) {
    if (!current(candidate)) {
      return;
    }
    if (value !== "off") {
      cancel(candidate, "fresh Art status: " + value);
      return;
    }
    recheck(candidate, function () {
      if (!current(candidate)) {
        return;
      }
      freshOff(function (finalValue) {
        if (!current(candidate)) {
          return;
        }
        if (finalValue !== "off" || !permitted()) {
          cancel(candidate, "final Art check blocked");
          return;
        }
        // Let a veto frame already buffered after this reply cancel the candidate.
        setTimeout(function () {
          if (!current(candidate) || !permitted()) {
            return;
          }
          clearTimeout(candidate.timer);
          pending = null;
          state.guard.pending = null;
          commitLaunch(why);
        }, 0);
      });
    });
  });
}

function restartTimers() {
  bootUntil = Date.now() + BOOT_DELAY_MS;
  inputCheckAt = 0;
  lookAgainAt = 0;
  returns = [];
  state.lastLaunch = 0;
  launchingSince = 0;
  resetHiddenTiming();
}
// Timers stop while the TV is suspended in standby. What was on screen before says little about now.
function resume(gapMs: number) {
  invalidate("TV resumed");
  restartTimers();
  inputs.forget();
  freshUntil = Date.now() + FRESH_SCREEN_MS;
  state.standby = false;
  watchedBeforeStandby = state.watched;
  forgetScreen();
  wake();
  const seconds = Math.max(0, Math.round(gapMs / MILLISECONDS_PER_SECOND));
  record("resumed", "TV woke up after " + Math.round(seconds / SECONDS_PER_MINUTE) + " min in standby", {
    name: "watcher.capability",
    data: { action: "status", reason: "on", code: seconds },
  });
}
// A device that was taken for switched off and is on again too soon for that had only dropped its signal.
function noteBack(key: string | null, isOn: boolean) {
  if (state.signalDrops || !isOn || lastOff?.key !== key || Date.now() - lastOff.at >= INPUT_BACK_MS) {
    return;
  }
  state.signalDrops = true;
  record("input", key + " had only dropped its signal, so it gets more time from now on", {
    name: "watcher.checking",
    data: { action: "hdmi", line: inputPort(key), status: "failed" },
  });
}
function inputOffMs() {
  return state.signalDrops ? INPUT_OFF_LONG_MS : INPUT_OFF_MS;
}
// While an external input is on screen, the launcher only comes back when nothing is on any more, or
// on Home where the TV reports it. Everything else is left alone: no guess may cover a game.
function watchInput() {
  const now = Date.now();
  if (!state.input || inputBusy || now < bootUntil || now < inputCheckAt) {
    return;
  }
  const input = state.input;
  inputBusy = true;
  inputCheckAt = now + INPUT_POLL_MS;
  function valid() {
    return watcherEnabled() && state.input === input;
  }
  function checkDevice() {
    if (!valid()) {
      inputBusy = false;
      return;
    }
    // Without a known input, the device that comes on next is the one that will be on screen.
    input.key = input.key || inputs.turnedOnWithin(Date.now() - input.openedAt);
    input.seenOn = input.seenOn || (!!input.key && !!inputs.isOn(input.key));
    const otherOn = !!input.key && inputs.isOn(input.key) === false && !!inputs.isAnyOn();
    if (!input.seenOn || (inputs.isAnyOn() !== false && !otherOn)) {
      input.offSince = 0;
      checkHome();
      return;
    }
    const offAt = Date.now();
    input.offSince = input.offSince || offAt;
    if (offAt - input.offSince >= inputOffMs()) {
      checkPower(otherOn);
    } else {
      checkHome();
    }
  }
  // The TV switches its devices off with it, and nothing must be opened in standby. Somebody can also have changed
  // to another device that is on.
  function checkPower(otherOn: boolean) {
    get(SAMSUNG_INFO_PATH, function (info) {
      const power = powerStateOf(info);
      if (!info || !valid()) {
        inputBusy = false;
      } else if (power !== undefined && power !== "on") {
        inputBusy = false;
        if (canLookQuickly()) {
          // The TV was switched off during a game. From here on it is like any other time.
          invalidate("TV power state unavailable or not on");
          state.leaving = false;
          resetTracking();
          enterStandby();
        } else {
          inputCheckAt = Date.now() + STANDBY_POLL_MS;
          state.standby = true;
        }
        saveSession();
      } else if (otherOn) {
        checkHome();
      } else {
        leaveInput();
      }
    });
  }
  function leaveInput() {
    snapshot(function (result) {
      inputBusy = false;
      if (!valid() || isUndecided(result, input.offSince + inputOffMs())) {
        return;
      }
      closeInput(DEVICE_OFF);
      if (!standAside(result)) {
        launchNow(DEVICE_OFF);
        expectConsole(INPUT_BACK_MS, BACK_DELAY_MS);
      }
      saveSession();
    });
  }
  function checkHome() {
    homeSignal.check(function (opened) {
      saveSession();
      if (!opened || !valid()) {
        checkApp();
        return;
      }
      inputBusy = false;
      closeInput("home pressed in " + (input.key || "external input"));
      launchNow("home pressed in " + (input.key || "external input"));
      saveSession();
    });
  }
  // An app button on the remote also leaves the input. Ask about one app at a time.
  function checkApp() {
    const ids = state.apps.filter(reportsVisibility);
    if (!ids.length || !valid()) {
      inputBusy = false;
      return;
    }
    const id = ids[inputAppTurn % ids.length];
    appStatus(id, function (app) {
      inputBusy = false;
      if (!valid()) {
        return;
      }
      if (app) {
        noteStatus(id, app);
      }
      if (!app?.visible) {
        inputAppSeen = null;
        inputAppTurn += 1;
      } else if (inputAppSeen !== id) {
        inputAppSeen = id;
      } else {
        closeInput("another app is active");
        state.watched = id;
        state.seen = true;
        saveSession();
      }
    });
  }
  if (inputs.age() >= INPUT_READ_MS) {
    inputs.refresh(checkDevice);
  } else {
    checkDevice();
  }
}
// Without the installed apps, an app on screen looks the same as Samsung Home. That only happens
// when the TV restarted this service and its saved session was not readable.
function appsUnknown() {
  if (state.apps.length || launcherReported || (uptimeSeconds() || 0) <= RECENT_BOOT_SECONDS) {
    return false;
  }
  block("app inventory unavailable");
  return true;
}

function tick() {
  const tickAt = Date.now();
  const gap = lastTickAt ? tickAt - lastTickAt : 0;
  state.heartbeats += 1;
  lastTickAt = tickAt;
  if (Math.abs(gap) > WAKE_GAP_MS) {
    if (clockWasCorrected()) {
      restartTimers();
    } else {
      resume(gap);
    }
  } else if (gap > HELD_UP_MS && isWaking()) {
    record("wake", "this helper was held up for " + gap + " ms", {
      name: "watcher.checking",
      data: { action: "status", status: "failed", code: gap },
    });
  }
  if (!watcherEnabled()) {
    return;
  }
  lifeSign?.beat();
  if (platformVersion() >= BACKGROUND_RULES_PLATFORM) {
    if (!state.standby && !isWaking()) {
      companion?.look();
    }
    pageCloser.look();
  }
  watchInput();
  if (state.leaving || busy || pending || restoring || !sessionReady) {
    return;
  }
  // Follow an app that the launcher opened at once, even before the TV type is known, so Home pressed meanwhile is
  // noticed. An app from before a restart of this service has already been looked at, and waits like everything else.
  const openedApp = launcherReported && !!state.watched;
  if ((tickAt < bootUntil && !openedApp) || tickAt < lookAgainAt) {
    return;
  }
  if ((!permitted() && !(state.guard.capability === "unknown" && openedApp)) || appsUnknown()) {
    return;
  }
  if (wokeAt) {
    if (state.standby) {
      waitForPower();
    } else if (coldStart) {
      openAfterPowerOn();
    } else {
      openAfterStandby();
    }
    return;
  }
  if (inputs.age() >= (isWaking() ? WAKING_BASELINE_MS : INPUT_BASELINE_MS)) {
    // A later reading can then tell which device has only just come on.
    inputs.refresh(function () {
      if (lastOff) {
        noteBack(lastOff.key, inputs.isOn(lastOff.key) === true);
      }
    });
  }
  busy = true;
  const number = ++scanNumber;
  const epoch = state.epoch;
  let finished = false;
  let cancelScan: (() => void) | null = null;
  // Some apps never report themselves visible (YouTube, some third-party players), and Tizen 10
  // reports others only under their store ID. Meanwhile, follow any app that does report itself,
  // so Home in it still returns.
  function followVisible(id: string) {
    state.unseenScanAt = Date.now();
    scan(function (result) {
      if (valid() && state.watched === id && result.visible && result.visible !== id) {
        record("unseen", id + " never reported visible; following " + result.visible, {
          name: "watcher.unseen",
          data: { app_id: id },
        });
        standAside(result, id);
      }
      done();
    });
  }
  function followDue() {
    return Date.now() - (state.unseenScanAt || 0) >= INVENTORY_SCAN_INTERVAL_MS;
  }
  // The TV does not know this app, so it cannot say when Home closes it. It may report Samsung Home.
  function followUnknown(id: string) {
    lookAgainAt = Date.now() + UNKNOWN_APP_POLL_MS;
    homeSignal.check(function (opened) {
      if (opened && valid() && state.watched === id) {
        reclaim("home pressed in " + id, done);
      } else {
        done();
      }
    });
  }
  // Direct status checks keep this watchdog; an inventory scan swaps it for its own deadline.
  const watchdog = setTimeout(done, isWaking() ? WAKING_WATCHDOG_MS : SCAN_WATCHDOG_MS);
  function done() {
    if (finished) {
      return;
    }
    finished = true;
    saveSession();
    clearTimeout(watchdog);
    // Stop the scan's queue and open requests before `busy` is released, so the next poll's scan
    // never runs beside a stale one.
    cancelScan?.();
    if (abortScan === done) {
      abortScan = null;
    }
    if (number === scanNumber) {
      busy = false;
    }
  }
  abortScan = done;
  function scan(cb: (value: AppSnapshot) => void, options?: SnapshotOptions) {
    clearTimeout(watchdog);
    cancelScan = snapshot(cb, options);
  }
  // The watched app went off screen: Home, or another app opened with its button on the remote. Such an app
  // is running by then, while Samsung Home starts apps of its own in the background a little later. So
  // every app is asked once, over several scans on a slow TV, and then only what runs.
  function checkNextApp(id: string) {
    const left = nextAppsLeft || likelyApps(id);
    const running = nextAppsLeft ? appsToRecheck() : [];
    const ids = running.concat(
      left.filter(function (app) {
        return running.indexOf(app) < 0;
      }),
    );
    function decide(result: AppSnapshot) {
      if (!valid() || state.watched !== id || standAside(result, id, true)) {
        done();
        return;
      }
      followNextApp(result, left);
      const hiddenFor = Date.now() - state.watchedHiddenSince;
      if (hiddenFor < APP_START_GRACE_MS && (nextApp || nextAppsLeft?.some(canOpenAlone))) {
        homeSignal.look(function (homeOpen) {
          if (homeOpen && valid() && state.watched === id) {
            reclaim("home pressed in " + id, done);
          } else {
            done();
          }
        });
      } else if (hiddenFor >= watchedHiddenGrace()) {
        reclaim("home pressed in " + id, done);
      } else {
        done();
      }
    }
    scan(decide, { ids: ids, limitMs: isWaking() ? WAKING_REPLY_MS : NEXT_APP_SCAN_MS });
  }
  function followNextApp(result: AppSnapshot, left: readonly string[]) {
    nextAppsLeft = left.filter(function (app) {
      return !result.answered[app] && !unknownIds[app];
    });
    if (nextApp) {
      nextApp = result.answered[nextApp] && !result.running[nextApp] ? null : nextApp;
      return;
    }
    nextApp = startingApp(result, left);
    if (nextApp) {
      record("wait", nextApp + " is starting, so it gets a moment", {
        name: "watcher.checking",
        data: { action: "watch", app_id: nextApp },
      });
    }
  }
  function valid() {
    return !finished && watcherEnabled() && !state.leaving && epoch === state.epoch && number === scanNumber;
  }
  function scanBeforeBootFallback(cb: (value: AppSnapshot) => void, options?: SnapshotOptions) {
    scan(function (result) {
      // An app can become visible during the scan. Confirm an empty result before opening.
      if (valid() && result.complete && result.visible === null) {
        scan(cb, options);
      } else {
        cb(result);
      }
    }, options);
  }
  // `known` is a fresh answer about the watched app, so a slow TV is not asked twice.
  function checkScreen(known?: AppStatus) {
    appStatus(SELF, function (me, unavailable) {
      checkLauncher(launcherView.judge(me, unavailable), known);
    });
  }
  function checkLauncher(me: AppStatus | null, known?: AppStatus) {
    if (!valid() || !me) {
      done();
      return;
    }
    const now = Date.now();
    if (me.visible) {
      state.selfVisible = true;
      state.standby = false;
      state.hiddenSince = 0;
      shownSinceReturn = true;
      // The launcher stays on screen for a moment after opening an app; keep that watch until the
      // app has had time to cover it. A real return to the launcher resets it through /home.
      if (now - state.watchAt >= WATCH_COVER_GRACE_MS) {
        bootHeld = false;
        state.watched = null;
        state.seen = false;
        resetWatchedTiming();
      }
      if (now - (state.snapAt || 0) > (usesStoreIds() ? STORE_SCAN_INTERVAL_MS : INVENTORY_SCAN_INTERVAL_MS)) {
        state.snapAt = now;
        homeSignal.learn(function () {
          if (!valid()) {
            done();
            return;
          }
          const few = isSettling();
          scan(
            function (result) {
              if (valid() && (result.complete || !isFrame())) {
                state.running = few ? Object.assign({}, state.running, result.running) : result.running;
              }
              done();
            },
            few ? afterStandby() : undefined,
          );
        });
      } else {
        done();
      }
      return;
    }
    if (state.selfVisible !== false) {
      state.hiddenSince = now;
    }
    state.selfVisible = false;
    if (isPageStarting()) {
      lookAgainAt = now + PAGE_START_POLL_MS;
      done();
      return;
    }
    const byOwnScreen = isSettling() && shownSinceReturn && !ownScreenSeen;
    const settling = now - state.hiddenSince < hiddenGrace() || (now - state.watchAt < APP_GRACE_MS && !byOwnScreen);
    // Frame waits out the grace period even for a watched app; other TVs check it at once.
    if (settling && isFrame()) {
      done();
      return;
    }
    if (state.watched) {
      const id = state.watched;
      const checkWatched = function (watched: AppStatus | null, unavailable: boolean) {
        if (!valid() || state.watched !== id) {
          done();
          return;
        }
        if (!watched) {
          if (!unavailable || state.seen || isFrame()) {
            done();
          } else if (followDue()) {
            followVisible(id);
          } else {
            followUnknown(id);
          }
          return;
        }
        if (watched.visible) {
          state.seen = true;
          nextApp = null;
          nextAppsLeft = null;
          state.watchedHiddenSince = 0;
          noteStatus(id, watched);
        } else if (state.seen) {
          state.watchedHiddenSince = state.watchedHiddenSince || Date.now();
          if (!isFrame() && state.guard.capability !== "unknown") {
            checkNextApp(id);
            return;
          }
          if (Date.now() - state.watchedHiddenSince >= watchedHiddenGrace()) {
            const reason = "home pressed in " + id;
            if (state.guard.capability !== "unknown") {
              reclaim(reason, done);
            } else if (bootHeld) {
              // A TV shortcut can replace the watched app while the boot fallback waits.
              scanBeforeBootFallback(
                function (result) {
                  if (valid() && (result.complete || result.visible) && !standAside(result, id, true)) {
                    reclaim(reason, done);
                  } else {
                    done();
                  }
                },
                { ids: state.apps.indexOf(id) < 0 ? state.apps.concat(id) : state.apps },
              );
            } else {
              done();
            }
            return;
          }
        } else if (watched.running) {
          state.watchedRan = true;
          state.watchedStoppedSince = 0;
          if (followDue()) {
            followVisible(id);
            return;
          }
        } else if (state.watchedRan) {
          // It ran and has stayed stopped, so it closed and can't be covering the launcher.
          // Without this, an app that never reports itself visible held the watcher forever.
          if (!state.watchedStoppedSince) {
            state.watchedStoppedSince = Date.now();
          }
          if (Date.now() - (state.watchedStoppedSince || 0) >= WATCH_STOP_GRACE_MS) {
            record("unwatched", id + " stopped running", { name: "watcher.unwatched", data: { app_id: id } });
            state.watched = null;
            state.watchedHiddenSince = 0;
          }
        }
        done();
      };
      if (known) {
        checkWatched(known, false);
      } else {
        appStatus(id, checkWatched);
      }
      return;
    }
    if (settling) {
      done();
      return;
    }
    const scanAt = Date.now();
    let options: SnapshotOptions | undefined;
    if (byOwnScreen) {
      options = afterStandby();
    } else if (isWaking() && canLookQuickly()) {
      options = { ids: likelyApps(""), limitMs: WAKE_PATIENCE_MS, parallel: MAX_PARALLEL_AFTER_STANDBY };
    }
    const scanInventory = state.guard.capability === "unknown" ? scanBeforeBootFallback : scan;
    scanInventory(function (result) {
      if (!valid()) {
        done();
        return;
      }
      // A failed status reads as "not running" except on Frame TVs, where any gap blocks a
      // relaunch. The TV's API can stall for seconds while Samsung Home loads.
      // While the TV type is unknown, a partial scan can identify a visible app.
      // Wait for a complete scan before using it to open AeroTizen.
      const allowPartial = !isFrame() && (state.guard.capability !== "unknown" || result.visible !== null);
      const undecided = isUndecided(result, state.hiddenSince);
      const covered = (result.complete || allowPartial) && !undecided && !standAside(result);
      // Scans that hit their deadline are logged by snapshot() as scan-timeout.
      const tookMs = Date.now() - scanAt;
      if (!result.timedOut && tookMs >= SLOW_SCAN_MS) {
        record("slow-scan", "app inventory took " + tookMs + " ms" + (result.complete ? "" : ", incomplete"), {
          name: "watcher.checking",
          data: {
            action: "list",
            status: result.complete ? "ok" : "failed",
            code: tookMs,
            column: state.apps.length,
          },
        });
      }
      if (covered) {
        ownScreenSeen = ownScreenSeen || byOwnScreen;
        reclaim("covered without an app", done);
      } else if (undecided) {
        lookAgainAt = result.complete ? Date.now() + APP_START_POLL_MS : 0;
        homeSignal.look(function (homeOpen) {
          if (homeOpen && valid()) {
            reclaim("covered without an app", done);
          } else {
            done();
          }
        });
      } else {
        done();
      }
    }, options);
  }
  const app = state.watched;
  if (!app || !state.seen || state.watchedHiddenSince || isFrame()) {
    checkScreen();
    return;
  }
  // One question is enough while the watched app stays on screen.
  appStatus(app, function (watched) {
    if (valid() && state.watched === app && watched && !watched.visible) {
      checkScreen(watched);
    } else {
      done();
    }
  });
}

function discoverCapability() {
  if (!watcherEnabled()) {
    return;
  }
  get(SAMSUNG_INFO_PATH, function (info) {
    if (!watcherEnabled()) {
      return;
    }
    powerStateOf(info);
    // Missing optional flags on a valid TV keep the non-Frame path.
    const capability = tvCapability(info);
    state.guard.capability = capability;
    if (tvLog.isNewType(capability)) {
      record("capability", capability);
    }
    if (capability === "frame") {
      stopWaking();
      art.start();
      bootLaunch();
    } else if (capability === "non-frame" || capability === "not-advertised") {
      state.guard.artMode = "not-supported";
      bootLaunch();
    } else {
      block("TV capability unknown");
      capabilityRetry = setTimeout(discoverCapability, info ? CAPABILITY_RETRY_MS : NO_ANSWER_RETRY_MS);
    }
  });
}
function updateMode() {
  const mode = homeMode.read().mode;
  if (mode !== loggedMode) {
    loggedMode = mode;
    diagnostics.record("service.mode", { mode: mode });
  }
  invalidate("Home routing mode changed");
  resetTracking();
  scanNumber += 1;
  busy = false;
  clearInterval(interval);
  clearTimeout(capabilityRetry);
  clearTimeout(bootFallback);
  clearTimeout(bootTimer);
  if (interval || capabilityRetry || bootFallback || bootTimer) {
    art.stop();
  }
  interval = undefined;
  capabilityRetry = undefined;
  bootFallback = undefined;
  bootTimer = undefined;
  if (!started || !watcherEnabled()) {
    return;
  }
  bootUntil = Date.now() + BOOT_DELAY_MS;
  bootDone = false;
  interval = setInterval(tick, WATCHER_POLL_INTERVAL_MS);
  bootFallback = setTimeout(bootLaunch, usesStoreIds() ? LATE_BOOT_FALLBACK_MS : BOOT_FALLBACK_MS);
  discoverCapability();
}
function controlHome(req: IncomingMessage, res: ServerResponse) {
  function reply(code: number, value: unknown) {
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(value));
  }
  const headers = req.headers || {};
  if (req.method !== "POST") {
    reply(HTTP_STATUS.methodNotAllowed, { error: "POST required" });
    return;
  }
  if (headers.origin || headers["x-aerotizen-home"] !== LOCAL_CONTROL_MARKER) {
    reply(HTTP_STATUS.forbidden, { error: "Local native control required" });
    return;
  }
  if (headers["content-type"] !== "application/json") {
    reply(HTTP_STATUS.unsupportedMedia, { error: "JSON required" });
    return;
  }
  let body = "";
  let finished = false;
  if (req.setEncoding) {
    req.setEncoding("utf8");
  }
  req.on("data", function (chunk: string | Buffer) {
    if (finished) {
      return;
    }
    body += chunk.toString();
    if (body.length > MAX_MODE_REQUEST_CHARACTERS) {
      finished = true;
      reply(HTTP_STATUS.tooLarge, { error: "Request too large" });
    }
  });
  req.on("error", function () {
    if (!finished) {
      finished = true;
      reply(HTTP_STATUS.badRequest, { error: "Request failed" });
    }
  });
  req.on("end", function () {
    if (finished) {
      return;
    }
    finished = true;
    try {
      reply(HTTP_STATUS.ok, homeMode.change(JSON.parse(body)));
    } catch (e) {
      reply(HTTP_STATUS.conflict, { error: errorMessage(e), homeControl: homeMode.read() });
    }
  });
}
function diagnosticRequest(req: IncomingMessage, res: ServerResponse, pathname: string) {
  const headers = req.headers || {};
  function reply(code: number, data: unknown) {
    const responseHeaders: Record<string, string | string[]> = {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    };
    if (headers.origin === "null" || headers.origin === "file://") {
      responseHeaders["Access-Control-Allow-Origin"] = headers.origin;
    }
    res.writeHead(code, responseHeaders);
    res.end(JSON.stringify(data));
  }
  if (pathname === DIAGNOSTIC_PATHS.logs) {
    if (req.method !== "GET" || headers.origin || headers["x-aerotizen-diagnostics"] !== LOCAL_CONTROL_MARKER) {
      reply(HTTP_STATUS.forbidden, { error: "Developer connection required" });
      return;
    }
    reply(HTTP_STATUS.ok, diagnosticContext.enrich(diagnostics.snapshot(), homeMode.read(), state));
    return;
  }
  if (req.method !== "POST" || (headers.origin && headers.origin !== "null" && headers.origin !== "file://")) {
    reply(HTTP_STATUS.forbidden, { error: "Local launcher events required" });
    return;
  }
  let body = "";
  let finished = false;
  if (req.setEncoding) {
    req.setEncoding("utf8");
  }
  req.on("data", function (chunk: string | Buffer) {
    if (finished) {
      return;
    }
    body += chunk.toString();
    if (body.length > MAX_EVENT_BATCH_CHARACTERS) {
      finished = true;
      reply(HTTP_STATUS.tooLarge, { error: "Event batch too large" });
    }
  });
  req.on("error", function () {
    if (!finished) {
      finished = true;
      reply(HTTP_STATUS.badRequest, { error: "Event batch failed" });
    }
  });
  req.on("end", function () {
    if (finished) {
      return;
    }
    finished = true;
    try {
      const packet: unknown = JSON.parse(body);
      const events = eventBatch(packet);
      if (
        !Array.isArray(events) ||
        events.length > MAX_EVENT_BATCH_RECORDS ||
        events.some(function (item) {
          return object(item)?.source !== "ui";
        }) ||
        !diagnostics.ingest(events)
      ) {
        reply(HTTP_STATUS.badRequest, { error: "Invalid event batch" });
        return;
      }
      diagnosticContext.accept(packet);
      reply(HTTP_STATUS.ok, { schema_version: 1, accepted: events.length });
    } catch (e) {
      reply(HTTP_STATUS.badRequest, { error: "Invalid event batch" });
    }
  });
}
const COMPANION_NEWS: Readonly<Record<CompanionNews, { event: string; text: (name: string) => string }>> = {
  accepted: { event: "service.launch_accepted", text: (name) => "the TV starts the " + name },
  asked: { event: "service.launch_requested", text: (name) => "asked the TV for the " + name },
  gone: { event: "service.unavailable", text: (name) => "the " + name + " is gone" },
  moved: { event: "service.duplicate", text: (name) => "the " + name + " starts anew, to be ended at another time" },
  ready: { event: "service.ready", text: (name) => "the " + name + " is there" },
  refused: { event: "service.start_failed", text: (name) => "the TV did not start the " + name },
};
function startService(id: string, accepted: () => void, failed: (error?: unknown) => void) {
  try {
    const control = tizen.ApplicationControl && new tizen.ApplicationControl(SERVICE_OPERATION);
    if (!control || !tizen.application.launchAppControl) {
      failed();
      return;
    }
    tizen.application.launchAppControl(control, id, accepted, failed);
  } catch (e) {
    failed(e);
  }
}
function followCompanion() {
  return createCompanion({
    age: runningMs,
    role: role,
    start: startService,
    tell(news, other, count, error) {
      const { event, text } = COMPANION_NEWS[news];
      const cause = object(error)?.name;
      record("companion", text(HELPER_NAMES[other]) + (typeof cause === "string" ? " (" + cause + ")" : ""), {
        name: event,
        data: { mode: other === "spare" ? "hold" : "watcher", code: count, error: cause },
      });
    },
  });
}
// The helper that has the port can then tell whether another one is ready to take over.
function sayHello() {
  helloAt = runningMs();
  try {
    const path = HOME_WATCHER_PATHS.companion + "?role=" + role + "&ms=" + Math.round(helloAt);
    const options = {
      host: LOOPBACK_HOST,
      port: WATCHER_PORT,
      path: path,
      agent: false,
      headers: { Connection: "close" },
    };
    http
      .get(options, function (res) {
        let body = "";
        res.on("data", function (chunk) {
          body += chunk;
        });
        res.on("end", function () {
          if (parseObject(body)?.start_anew === true) {
            leave("asked to start anew");
          }
        });
      })
      .on("error", function () {});
  } catch (e) {
    /* the next one follows soon */
  }
}
// Only the helper that has the port writes the log.
function openLog() {
  try {
    require("./diagnostics-store")(storageHost, function (storage) {
      if (storage && !stopped) {
        diagnostics.attach(storage);
      }
    });
  } catch (e) {
    /* optional log storage */
  }
}
// The log only tells what a helper has seen. This tells when there was none.
function recordGap(gap: LifeGap | null) {
  if (!gap) {
    return;
  }
  const seconds = Math.round(gap.awakeMs / MILLISECONDS_PER_SECOND);
  diagnostics.record("service.exit", {
    status: gap.stopped ? "confirmed" : "unconfirmed",
    code: seconds,
    duration_ms: Date.now() - gap.at,
    line: gap.freeMemoryMb ?? undefined,
  });
  state.guard.history.push({
    at: gap.at,
    kind: "gap",
    detail:
      "no helper from here on, for " +
      Math.round(seconds / SECONDS_PER_MINUTE) +
      " min with the TV on" +
      (gap.freeMemoryMb === null ? "" : ", " + gap.freeMemoryMb + " MB were free") +
      (gap.stopped ? ". The TV had stopped it" : ""),
  });
  state.guard.history.sort(byTime);
}
function openLifeSign() {
  require("./home-store")(
    storageHost,
    function (storage) {
      if (stopped) {
        return;
      }
      settleLifeSign = function () {
        storage?.settle?.();
      };
      lifeSign = createLifeSign(storage, {
        awakeMs: monotonicMs,
        bootId: bootId,
        freeMemoryMb: freeMemoryMb,
        now: Date.now,
      });
      recordGap(lifeSign.gap());
    },
    LIFE_SIGN_FILENAME,
    MAX_LIFE_SIGN_CHARACTERS,
    true,
  );
}
function retire() {
  leave("another version is installed, so this helper makes room for it");
}
// Ends this process. The TV or the other helper starts it again.
function leave(why: string) {
  if (retiring) {
    return;
  }
  retiring = true;
  record("retired", why, { name: "service.exit", data: { action: "apply" } });
  setTimeout(function () {
    onExit();
    try {
      tizen.application.getCurrentApplication?.().exit();
    } catch (e) {
      /* ended below */
    }
    setTimeout(function () {
      process.exit(0);
    }, RETIRE_LIMIT_MS);
  }, RETIRE_DELAY_MS);
}
// Everything the TV check page shows. It never leaves the TV by itself.
function checkReply(): TvCheckReply {
  const uptime = uptimeSeconds();
  return {
    schema_version: TV_CHECK_SCHEMA_VERSION,
    answers: tvLog.stats(),
    checking_s: Math.round((state.heartbeats * WATCHER_POLL_INTERVAL_MS) / MILLISECONDS_PER_SECOND),
    companion: (platformVersion() >= BACKGROUND_RULES_PLATFORM && companion?.state()) || null,
    history: state.guard.history,
    inputs: inputs.readings(),
    inputs_readable: inputs.isReadable(),
    mode: homeMode.read().mode,
    platform: platformVersion(),
    samsung_home: homeSignal.describe(),
    uptime_s: uptime === null ? null : Math.round(uptime),
  };
}
let disposeIpControl: (() => void) | undefined;
function openSession() {
  const ready = function () {
    if (sessionReady || stopped) {
      return;
    }
    sessionReady = true;
    clearTimeout(sessionDeadline);
    beginSession();
  };
  // Storage that never answers must not keep the launcher away after a power-on.
  sessionDeadline = setTimeout(ready, SESSION_WAIT_MS);
  require("./home-store")(
    storageHost,
    function (storage) {
      if (sessionReady || stopped) {
        return;
      }
      settleSession = function () {
        storage?.settle?.();
      };
      session = createWatcherSession(storage, {
        bootId,
        now: function () {
          return Date.now();
        },
        suspended: suspendedSeconds,
        uptime: uptimeSeconds,
      });
      ready();
    },
    WATCHER_SESSION_FILENAME,
    MAX_WATCHER_SESSION_CHARACTERS,
    true,
  );
}
export const onStart = () => {
  if (started) {
    return;
  }
  started = true;
  freshUntil = Date.now() + FRESH_SCREEN_MS;
  clockWasCorrected();
  const uptime = uptimeSeconds();
  diagnostics.record("service.start", {
    code: uptime === null ? undefined : Math.round(uptime),
    line: processId(),
    mode: role === "spare" ? "hold" : "watcher",
  });
  note(
    "start",
    HELPER_NAMES[role] +
      " started" +
      (uptime === null ? "" : ", TV on for " + Math.round((uptime / SECONDS_PER_MINUTE) * 10) / 10 + " min"),
  );
  try {
    disposeIpControl = require("./ip-control")(
      tizenHost && { messageport: tizenHost.messageport, filesystem: storageHost?.filesystem },
      (event, data) => diagnostics.record(event, data),
    );
  } catch (error) {
    diagnostics.record("ip_control.start_failed", {
      reason: "ip_control_initialization_failed",
      error: object(error)?.name,
    });
  }
  setTimeout(function () {
    diagnosticContext.start();
  }, 0);
  companion = followCompanion();
  server = http.createServer(function (req, res) {
    const url = require("url").parse(req.url || "", true);
    const query = url.query;
    const pathname = url.pathname || "";
    if (pathname === DIAGNOSTIC_PATHS.logs || pathname === DIAGNOSTIC_PATHS.events) {
      diagnosticRequest(req, res, pathname);
      return;
    }
    if (pathname === HOME_WATCHER_PATHS.companion) {
      const startAnew = isHelperRole(query.role) && !!companion?.hear(query.role, Number(query.ms) || 0);
      res.writeHead(HTTP_STATUS.ok, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ start_anew: startAnew }));
      return;
    }
    if (["/home", "/leave", "/watch"].indexOf(pathname) >= 0) {
      diagnostics.record("service.request", {
        action: pathname.slice(1),
        app_id: pathname === "/watch" ? query.id : undefined,
      });
    }
    if (pathname === HOME_CONTROL_PATH) {
      controlHome(req, res);
      return;
    }
    if (
      (pathname === "/watch" && query.id !== undefined && typeof query.id !== "string") ||
      (pathname === "/apps" && query.ids !== undefined && typeof query.ids !== "string")
    ) {
      res.writeHead(HTTP_STATUS.badRequest, {
        "Access-Control-Allow-Origin": "*",
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ error: "Invalid app identifiers" }));
      return;
    }
    if (
      pathname === "/startup" &&
      typeof query.data === "string" &&
      query.data.length <= MAX_STARTUP_TRACE_CHARACTERS
    ) {
      try {
        const trace = object(JSON.parse(query.data));
        if (
          trace &&
          typeof trace.script_at === "number" &&
          Array.isArray(trace.marks) &&
          trace.marks.length <= MAX_STARTUP_MARKS
        ) {
          state.startup = trace;
        }
      } catch (e) {
        /* Ignore malformed diagnostics. */
      }
    }
    if (["/home", "/leave", "/watch"].indexOf(pathname) >= 0) {
      launcherReported = true;
      state.standby = false;
      stopWaking();
      if (pathname !== "/home") {
        giveBackNumber += 1;
        switchedOnAt = 0;
        consoleUntil = 0;
      }
    }
    if (PAGE_REPORTS[pathname] !== undefined) {
      pageRuns = true;
      launcherView.hearPage(PAGE_REPORTS[pathname]);
      shownSinceReturn = shownSinceReturn || !!PAGE_REPORTS[pathname];
      pageStartsSince = shownSinceReturn ? pageStartsSince : 0; // it has loaded, but something else is on screen
    }
    if (pathname === "/inputs") {
      inputs.learn(readInputReport(query.list));
      hearInput(query.main);
    }
    if (pathname === "/check") {
      res.writeHead(HTTP_STATUS.ok, {
        "Access-Control-Allow-Origin": "*",
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(checkReply()));
      return;
    }
    if (pathname === "/retire" && update.isOther(query.version)) {
      retire();
    }
    if (pathname === "/watch" && (watcherEnabled() || !modeLoaded)) {
      invalidate("app launch requested");
      state.watched = typeof query.id === "string" ? query.id || null : null;
      note("open", "opened " + (state.watched || "an app"));
      tvLog.forget(state.watched || "");
      state.seen = false;
      state.leaving = false;
      state.input = null;
      returns = [];
      freshUntil = 0;
      resetWatchedTiming();
      state.watchAt = Date.now();
      watchedSince = state.watchAt;
      homeSignal.begin(state.watched || "");
    } else if (pathname === "/apps") {
      invalidate("app inventory changed");
      state.apps = (typeof query.ids === "string" ? query.ids : "").split(",").filter(Boolean);
      state.snapAt = 0; // re-read what is running before Home can be pressed
      unknownIds = {};
    } else if (pathname === "/leave" && typeof query.input === "string") {
      reportedInput = null;
      const key = HDMI_INPUT.test(query.input) ? query.input : null;
      openInput(key, OPENED_HERE, query.input === LIVE_TV_INPUT, query.on === "1");
    } else if (pathname === "/leave") {
      invalidate("Samsung Home escape");
      note("open", "opened Samsung Home");
      state.leaving = true;
      resetTracking();
    } else if (pathname === "/home") {
      invalidate("launcher returned");
      note("home", "launcher came to the front");
      state.snapAt = 0; // what runs in the background now is not news when an app closes
      state.leaving = false;
      resetTracking();
    }
    const response = Object.assign({}, state, {
      art: art.getState(),
      homeControl: homeMode.read(),
      awaitConsoleMs: awaitConsoleMs(),
      consoleDelayMs: consoleDelayMs,
      consoleOn: inputs.consoleOn(),
      retiring: retiring,
      spare: companion?.state(),
      version: update.running,
    });
    res.writeHead(HTTP_STATUS.ok, {
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(response));
    saveSession();
  });
  const listen = function () {
    if (server && !server.listening) {
      server.listen(WATCHER_PORT, LOOPBACK_HOST);
    }
  };
  server.on("listening", function () {
    if (duplicate && update.isReplaced()) {
      retire(); // the next copy is a newer one, or another old one that does the same
      return;
    }
    ownsPort = true;
    openLog();
    companion?.begin();
    updateMode();
    beginSession();
  });
  server.on("error", function (e?: { code?: string } | null) {
    if (e && e.code === "EADDRINUSE" && !duplicate) {
      duplicate = true;
      // Where the TV ends services, there are always two on purpose.
      if (platformVersion() < BACKGROUND_RULES_PLATFORM) {
        diagnostics.record("service.duplicate");
      }
    }
    if (server?.listening) {
      return;
    }
    if (ownsPort) {
      ownsPort = false;
      updateMode();
    }
    clearTimeout(listenRetry);
    if (stopped || retiring) {
      return;
    }
    if (helloAt === null || runningMs() - helloAt >= HELLO_INTERVAL_MS) {
      if (update.isReplaced()) {
        retire();
        return;
      }
      sayHello();
    }
    // The TV can stop the copy that owns the port. This one then takes over.
    listenRetry = setTimeout(listen, LISTEN_RETRY_MS);
  });
  listen();
  require("./home-store")(storageHost, function (storage, failed) {
    if (stopped) {
      return;
    }
    // The launcher can already have opened an app or input while the mode was loading.
    const { input, watched } = state;
    homeMode = createHomeMode(storage, updateMode, failed);
    modeLoaded = true;
    updateMode();
    if (watcherEnabled()) {
      state.input = input;
      state.watched = watched;
    }
    if (platformVersion() >= BACKGROUND_RULES_PLATFORM) {
      openLifeSign();
    }
    openSession();
  });
};
/** Makes this process the spare helper. Its own entry file calls this before the TV starts it. */
export const runAsSpare = () => {
  role = "spare";
};
export const onRequest = () => {};
export const onExit = () => {
  disposeIpControl?.();
  diagnostics.record("service.exit");
  diagnostics.flushStorage();
  note("stop", HELPER_NAMES[role] + " was stopped by the TV");
  flushSession();
  settleSession?.();
  if (watcherEnabled()) {
    lifeSign?.stop();
    settleLifeSign?.();
  }
  stopped = true;
  clearTimeout(listenRetry);
  clearTimeout(sessionDeadline);
  invalidate("service exit");
  scanNumber += 1;
  clearInterval(interval);
  clearTimeout(capabilityRetry);
  clearTimeout(bootFallback);
  clearTimeout(bootTimer);
  art.stop();
  if (server) {
    server.close();
    server = null;
  }
};
