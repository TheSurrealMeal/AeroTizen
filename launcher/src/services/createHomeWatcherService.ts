import type { AppFailure } from "../contracts/apps";
import type { HomeWatcherPlatform, HomeWatcherReply, HomeWatcherService } from "../contracts/homeWatcher";
import { HOME_WATCHER_PATHS as PATHS } from "../contracts/homeWatcher";
import type { AppCatalog } from "../shared/apps/appCatalog";
import { sourceKey } from "../shared/inputs/inputSources";

const REQUEST_TIMEOUT_MS = 1_500;
// Measured on a 2026 U8000H: just after standby the first answer takes 2 to 3 seconds.
const SLOW_REQUEST_TIMEOUT_MS = 4_000;
// This page's own clock stands still in standby, while the time of day goes on.
const STANDBY_LAG_MS = 5_000;
const SWITCHED_ON_MS = 30_000;
const READINESS_REQUEST_TIMEOUT_MS = 750;
const READINESS_RETRY_DELAY_MS = 200;
const APPCONTROL_FALLBACK_DELAY_MS = 1_500;
// Measured on a 2026 U8000H: a helper answers 4 to 5 seconds after the TV was asked to start it.
const SLOW_APPCONTROL_FALLBACK_DELAY_MS = 7_000;
// The launcher's other helper takes over within half a second when the TV ends the one that has answered so far.
const TAKEOVER_PATIENCE_MS = 2_000;
// A helper that is there but too busy to answer. The TV would only start another one that has to wait for it.
const BUSY_PATIENCE_MS = 10_000;
// A Tizen 10 QN80H cold boot needed about 18 seconds before its first HTTP reply.
const SERVICE_START_TIMEOUT_MS = 30_000;
// After an update the TV can still run two copies of the old service, one after the other.
const MAX_REPLACEMENTS = 4;
const APPCONTROL_FALLBACK_PLATFORM = 9;
// From here on, the TV ends services in the background. AppControl starts one that may stay there, and one that the
// TV starts again by itself, because config.xml has "allow.bgservice". What `wrt:service` starts goes away together
// with the launcher.
const BACKGROUND_RULES_PLATFORM = 10;
const KEEP_ALIVE_INTERVAL_MS = 30_000;
const HOME_CONTROL_PROTOCOL = 1;
const INVENTORY_QUERY = PATHS.apps + "?ids=";
const WATCH_QUERY = PATHS.watch + "?id=";
const HANDOFF_PATH = /^\/(home|leave|watch)(\?|$)/;
const START_METHODS = { appControl: "app_control", wrt: "wrt_service" } as const;

interface StartupWaiter {
  readonly done?: () => void;
  readonly failed?: AppFailure;
}

interface StartupAttempt {
  cancel(): void;
  readonly waiters: StartupWaiter[];
}

interface Dependencies {
  appId: string;
  catalog: Pick<AppCatalog, "preloadedStoreId">;
  /** Milliseconds on a clock that stands still while the TV is in standby. */
  elapsed?(): number;
  now(): number;
  /** Somebody just switched the TV on. For this long, a console can still turn out to have done it, or this one did. */
  onSwitchedOn?(consoleWithinMs: number, consoleOn: string | null, delayMs?: number): void;
  platform: HomeWatcherPlatform;
  timers: Pick<Window, "clearTimeout" | "setTimeout">;
  /** What this page runs. A service that runs something else is left over from before an update. */
  version?: string | null;
}

const readyFor = (value: HomeWatcherReply, appId: string) => {
  const control = value.homeControl;
  return (
    !!control &&
    typeof control === "object" &&
    "protocol" in control &&
    "app_id" in control &&
    control.protocol === HOME_CONTROL_PROTOCOL &&
    control.app_id === appId &&
    typeof value.heartbeats === "number"
  );
};
// The service answers before it has read the saved Home mode, and refuses every watch until then.
const loadingHomeMode = (value: HomeWatcherReply) => value.homeReady === false;
const cancelled = (error: unknown) =>
  !!error && typeof error === "object" && "cancelled" in error && error.cancelled === true;

export const createHomeWatcherService = ({
  appId,
  catalog,
  elapsed,
  now,
  onSwitchedOn,
  platform,
  timers,
  version,
}: Dependencies): HomeWatcherService => {
  let disposed = false;
  let leaving = false;
  let starting: StartupAttempt | undefined;
  let inventory: string | null = null;
  let inputs: string | null = null;
  let transition = 0;
  let homeRequest = 0;
  const requests = new Set<() => void>();
  let requestTimeoutMs = 0;
  let hasAnswered = false;
  let appControlFailed = false;
  let spareRequested = false;
  let cancelSpare: (() => void) | undefined;
  const hasBackgroundRules = () => platform.platformVersion() >= BACKGROUND_RULES_PLATFORM;
  const commandTimeout = () => {
    requestTimeoutMs ||= hasBackgroundRules() ? SLOW_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    return requestTimeoutMs;
  };
  const standbyLag = () => (elapsed ? now() - elapsed() : 0);
  let lag = standbyLag();

  const request = (
    path: string,
    done: (value: HomeWatcherReply) => void,
    failed: (timedOut: boolean) => void,
    timeoutMs = commandTimeout(),
  ) => {
    let active = true;
    let release = () => {};
    const cancel = () => {
      active = false;
      requests.delete(cancel);
      release();
    };
    requests.add(cancel);
    const finish = (callback: () => void) => {
      if (!disposed && active) {
        active = false;
        requests.delete(cancel);
        callback();
      }
    };
    release = platform.request(
      path,
      timeoutMs,
      (value) =>
        finish(() => {
          hasAnswered = true;
          done(value);
          startSpare(value);
        }),
      (timedOut) => finish(() => failed(timedOut)),
    );
    if (!active || disposed) {
      release();
    }
    return cancel;
  };

  // Only when the helper could not get the TV to start the other one. This one goes away with the launcher, but the TV
  // can start another one beside it that stays.
  const startSpare = ({ spare }: HomeWatcherReply) => {
    if (spare !== "failed" || spareRequested || disposed) {
      return;
    }
    spareRequested = true;
    platform.record("service.launch_requested", { method: START_METHODS.wrt, mode: "hold" });
    cancelSpare = platform.loadServiceModule(
      () => {
        if (!disposed) {
          platform.startWrtService(
            "spare",
            () => {},
            () => {},
          );
        }
      },
      () => {},
    );
  };

  // For a helper that the TV does not tell what is on screen or which devices are on.
  const inform = (path: string | null) => {
    if (path !== null && platform.available) {
      request(
        path,
        () => {},
        () => {},
      );
    }
  };

  const start = (done?: () => void, failed?: AppFailure) => {
    if (disposed) {
      return;
    }
    if (!platform.available) {
      failed?.();
      return;
    }
    if (starting) {
      starting.waiters.push({ done, failed });
      return;
    }
    let launched = false;
    let method: (typeof START_METHODS)[keyof typeof START_METHODS] | null = null;
    let reason: string | undefined;
    let retryTimer: number | undefined;
    let cancelProbe: (() => void) | undefined;
    let cancelModule: (() => void) | undefined;
    let platformVersion = 0;
    let appControlSince = 0;
    let appControlRefused = false;
    let replacements = 0;
    const since = now();
    const attempt: StartupAttempt = {
      waiters: [{ done, failed }],
      cancel() {
        timers.clearTimeout(deadline);
        timers.clearTimeout(retryTimer);
        cancelModule?.();
        cancelProbe?.();
      },
    };
    starting = attempt;
    const active = () => !disposed && starting === attempt;
    const finish = (ready: boolean, failure?: string) => {
      if (!active()) {
        return;
      }
      starting = undefined;
      attempt.cancel();
      platform.record(ready ? "service.ready" : "service.start_failed", {
        method,
        duration_ms: now() - since,
        reason: failure,
      });
      if (ready) {
        inform(platform.isHidden() ? PATHS.hidden : PATHS.shown);
        inform(inputs);
      }
      for (const waiter of attempt.waiters) {
        if (disposed) {
          break;
        }
        (ready ? waiter.done : waiter.failed)?.();
      }
    };
    const retry = () => {
      if (active()) {
        retryTimer = timers.setTimeout(poll, READINESS_RETRY_DELAY_MS);
      }
    };
    const probe = (path: string, done: (value: HomeWatcherReply) => void, failed: (timedOut: boolean) => void) => {
      let settled = false;
      const cancel = request(
        path,
        (value) => {
          settled = true;
          done(value);
        },
        (timedOut) => {
          settled = true;
          failed(timedOut);
        },
        READINESS_REQUEST_TIMEOUT_MS,
      );
      // An immediate transport failure can start another probe before this call returns.
      if (!active()) {
        cancel();
      } else if (!settled) {
        cancelProbe = cancel;
      }
    };
    const syncInventory = () => {
      const path = inventory;
      if (path === null) {
        return;
      }
      probe(
        path,
        () => {
          if (active()) {
            if (inventory !== path) {
              syncInventory();
            } else {
              finish(true);
            }
          }
        },
        retry,
      );
    };
    const accepted = (startMethod: (typeof START_METHODS)[keyof typeof START_METHODS]) => () => {
      if (active()) {
        platform.record("service.launch_accepted", { method: startMethod });
      }
    };
    const rejected = () => {
      if (active()) {
        reason = "service_start_rejected";
        appControlRefused = method === START_METHODS.appControl;
      }
    };
    const startWrt = () => {
      method = START_METHODS.wrt;
      reason = undefined;
      platform.record("service.launch_requested", { method });
      const cancel = platform.loadServiceModule(
        () => {
          if (active()) {
            platform.startWrtService("main", accepted(START_METHODS.wrt), rejected);
            // A launch acknowledgement is not readiness; the service may already run.
            poll();
          }
        },
        () => finish(false, "service_module_failed"),
      );
      cancelModule = cancel;
      if (!active()) {
        cancel();
      }
    };
    const launch = () => {
      launched = true;
      platformVersion = platform.platformVersion();
      if (appControlFailed) {
        startWrt();
        return;
      }
      method = START_METHODS.appControl;
      appControlSince = now();
      platform.record("service.launch_requested", { method });
      platform.startAppControl(accepted(START_METHODS.appControl), rejected);
      poll();
    };
    const patience = (timedOut: boolean) => {
      if (!hasBackgroundRules()) {
        return 0;
      }
      if (timedOut) {
        return BUSY_PATIENCE_MS;
      }
      return hasAnswered ? TAKEOVER_PATIENCE_MS : 0;
    };
    const appControlIsOver = () => {
      if (platformVersion < APPCONTROL_FALLBACK_PLATFORM || method !== START_METHODS.appControl) {
        return false;
      }
      const waited = now() - appControlSince;
      return platformVersion < BACKGROUND_RULES_PLATFORM
        ? waited >= APPCONTROL_FALLBACK_DELAY_MS
        : appControlRefused || waited >= SLOW_APPCONTROL_FALLBACK_DELAY_MS;
    };
    const unavailable = (timedOut: boolean) => {
      if (!active()) {
        return;
      }
      if (!launched && now() - since >= patience(timedOut)) {
        launch();
      } else if (launched && appControlIsOver()) {
        appControlFailed = platformVersion >= BACKGROUND_RULES_PLATFORM;
        startWrt();
      } else {
        retry();
      }
    };
    // A service from before 3.7.104 does not say what it runs, and only a restart of the TV ends it.
    const isLeftOver = (value: HomeWatcherReply) =>
      !!version && typeof value.version === "string" && value.version !== version && replacements < MAX_REPLACEMENTS;
    const replace = () => {
      replacements++;
      platform.record("service.request", { action: "apply" });
      probe(PATHS.retire + "?version=" + encodeURIComponent(version || ""), retry, retry);
    };
    function poll() {
      if (!active()) {
        return;
      }
      probe(
        PATHS.status,
        (value) => {
          if (!active()) {
            return;
          }
          if (value.retiring === true) {
            retry();
            return;
          }
          if (!readyFor(value, appId)) {
            unavailable(false);
            return;
          }
          if (isLeftOver(value)) {
            replace();
            return;
          }
          if (loadingHomeMode(value)) {
            retry();
            return;
          }
          if (inventory !== null) {
            syncInventory();
          } else {
            finish(true);
          }
        },
        unavailable,
      );
    }
    const deadline = timers.setTimeout(
      () => finish(false, reason || "service_start_timeout"),
      SERVICE_START_TIMEOUT_MS,
    );
    poll();
  };

  const tell = (
    path: string,
    done?: (value: HomeWatcherReply) => void,
    failed?: AppFailure,
    recover = true,
    version?: number,
  ) => {
    if (disposed || !platform.available || (path.startsWith(INVENTORY_QUERY) && path !== inventory)) {
      return;
    }
    const commandVersion = version ?? (HANDOFF_PATH.test(path) ? ++transition : undefined);
    const superseded = () => {
      if (commandVersion === undefined || commandVersion === transition) {
        return false;
      }
      failed?.({ name: "AbortError", cancelled: true });
      return true;
    };
    const retryWhenReady = () =>
      start(
        () => {
          if (!superseded()) {
            tell(path, done, failed, false, commandVersion);
          }
        },
        () => {
          if (!superseded()) {
            failed?.();
          }
        },
      );
    request(
      path,
      (value) => {
        if (superseded()) {
          return;
        }
        if (recover && path.startsWith(WATCH_QUERY) && loadingHomeMode(value)) {
          retryWhenReady();
          return;
        }
        platform.flushDiagnostics();
        if (path === PATHS.home && typeof value.awaitConsoleMs === "number") {
          const delayMs = typeof value.consoleDelayMs === "number" ? value.consoleDelayMs : 0;
          const consoleOn = !delayMs && typeof value.consoleOn === "string" ? value.consoleOn : null;
          onSwitchedOn?.(value.awaitConsoleMs, consoleOn, delayMs);
        }
        done?.(value);
      },
      () => {
        if (superseded()) {
          return;
        }
        platform.record("service.unavailable", { action: path.split("?")[0], error: "RequestFailed" });
        if (recover) {
          retryWhenReady();
        } else {
          failed?.();
        }
      },
    );
  };
  // The TV can end the service while an app is open, and not every TV starts it again. This page keeps
  // running behind the app, so it looks after the service for as long as it is hidden.
  let keepAliveTimer: number | undefined;
  const keepAlive = () => {
    timers.clearTimeout(keepAliveTimer);
    keepAliveTimer = undefined;
    if (disposed || !platform.available || !platform.isHidden()) {
      return;
    }
    keepAliveTimer = timers.setTimeout(() => {
      if (starting) {
        keepAlive();
        return;
      }
      request(PATHS.status, keepAlive, () => {
        platform.record("service.unavailable", { action: "status", error: "RequestFailed" });
        start();
        keepAlive();
      });
    }, KEEP_ALIVE_INTERVAL_MS);
  };
  const unwatch = platform.subscribeVisibility(() => {
    if (disposed) {
      return;
    }
    keepAlive();
    const before = lag;
    lag = standbyLag();
    if (platform.isHidden()) {
      // The TV stops this page soon, so this is the last chance to say so.
      inform(PATHS.hidden);
      return;
    }
    leaving = false;
    // The helper says so too, but it is slow at that moment.
    if (lag - before > STANDBY_LAG_MS) {
      onSwitchedOn?.(SWITCHED_ON_MS, null);
    }
    tell(PATHS.home, ({ apps }) => {
      // The TV restarted the service, and it could not read back which apps are installed.
      if (inventory !== null && Array.isArray(apps) && !apps.length) {
        tell(inventory);
      }
      inform(inputs);
    });
  });
  return {
    start,
    request: tell,
    watch(id, done, failed) {
      const storeId = catalog.preloadedStoreId(id) || id;
      tell(
        WATCH_QUERY + encodeURIComponent(storeId),
        (value) => {
          if (done) {
            if (value.watched === storeId) {
              done();
            } else {
              failed?.();
            }
          }
        },
        failed,
      );
    },
    reportApps(ids) {
      if (!disposed) {
        inventory = INVENTORY_QUERY + ids.map(encodeURIComponent).join(",");
        tell(inventory);
      }
    },
    reportInputs(sources) {
      if (disposed) {
        return;
      }
      const list = sources
        .filter(({ type }) => type === "HDMI")
        .map(({ connected, editName, number, type }) => ({ type, number, editName, on: connected === true }));
      const selected = sources.find((source) => source.selected);
      const main = selected && (selected.type === "HDMI" ? sourceKey(selected) : selected.type);
      const path =
        PATHS.inputs +
        "?list=" +
        encodeURIComponent(JSON.stringify(list)) +
        (main ? "&main=" + encodeURIComponent(main) : "");
      if (path !== inputs) {
        inputs = path;
        inform(path);
      }
    },
    reportStartup(trace) {
      if (!disposed) {
        tell(PATHS.startup + "?data=" + encodeURIComponent(JSON.stringify(trace)), undefined, () => {}, false);
      }
    },
    useSamsungHome() {
      if (disposed) {
        return;
      }
      if (!platform.available) {
        platform.notify("handoff.wouldOpenHome");
        return;
      }
      leaving = true;
      const request = ++homeRequest;
      const failed = (error?: unknown) => {
        if (disposed || request !== homeRequest) {
          return;
        }
        leaving = false;
        if (!cancelled(error)) {
          platform.notify("handoff.homeTryAgain");
        }
      };
      tell(
        PATHS.leave,
        (value) => {
          if (value.leaving !== true) {
            failed();
            return;
          }
          platform.openSamsungHome(() => {
            if (!disposed) {
              tell(PATHS.home);
              failed();
            }
          });
        },
        failed,
      );
    },
    isLeaving: () => leaving,
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      leaving = false;
      transition++;
      homeRequest++;
      starting?.cancel();
      starting = undefined;
      cancelSpare?.();
      timers.clearTimeout(keepAliveTimer);
      [...requests].forEach((cancel) => cancel());
      requests.clear();
      unwatch();
    },
  };
};
