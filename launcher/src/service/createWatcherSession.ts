import type { TvCheckEntry } from "../contracts/tvCheck";

import type { HomePreference } from "./createHomeMode";
import type { HomeSignalMemory } from "./createHomeSignal";
import type { InputMemory } from "./createInputMonitor";
import type { LauncherMemory } from "./createLauncherView";
import type { TvMemory } from "./createTvLog";

const SESSION_KEY = "aerotizen.watcher-session.v1";
const SESSION_VERSION = 2;
// Used when the TV hides its boot ID. The clock is corrected from the network after power-on.
const BOOT_TIME_TOLERANCE_MS = 120_000;
const MILLISECONDS_PER_SECOND = 1_000;
const MAX_CLOCK_DRIFT_SECONDS = 5;

export const WATCHER_SESSION_FILENAME = "aerotizen-watcher-session-v1.json";
export const MAX_WATCHER_SESSION_CHARACTERS = 65_536;

export interface WatchedInput {
  /** For example "HDMI:1", or null when the TV did not say which input took over. */
  readonly key: string | null;
  /** The device has been on since the input was opened. */
  readonly seenOn: boolean;
}

export interface WatcherSession {
  readonly apps: readonly string[];
  /** Until then, a console that is on is what switched the TV on. */
  readonly consoleUntil: number;
  readonly history: readonly TvCheckEntry[];
  readonly homeSignal: HomeSignalMemory;
  /** The apps that were running, on screen or not. */
  readonly inMemory: readonly string[];
  readonly input: WatchedInput | null;
  readonly inputsOn: InputMemory | null;
  readonly launcher: LauncherMemory;
  readonly leaving: boolean;
  readonly seen: boolean;
  /** A device was taken for switched off while it only dropped its signal for a moment. */
  readonly signalDrops: boolean;
  /** The TV was found in standby, so the screen will have changed. */
  readonly standby: boolean;
  readonly tv: TvMemory;
  readonly watched: string | null;
}

export interface BootClock {
  /** The kernel's ID for this power-on, or null when it is not readable. */
  bootId(): string | null;
  now(): number;
  /** Seconds the TV has spent suspended since it was powered on, or null when unknown. */
  suspended(): number | null;
  /** Seconds since the TV powered on, or null when the TV does not say. */
  uptime(): number | null;
}

interface RestoredSession extends WatcherSession {
  /** Saved since the TV was last powered on. */
  readonly current: boolean;
  /** The TV has been in standby since. */
  readonly slept: boolean;
}

const fields = (value: unknown): Readonly<Record<string, unknown>> | null =>
  value !== null && typeof value === "object" ? (value as Readonly<Record<string, unknown>>) : null;

const isIdList = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((id: unknown) => typeof id === "string");

const readHistory = (input: unknown): TvCheckEntry[] => {
  const history: TvCheckEntry[] = [];
  (Array.isArray(input) ? (input as unknown[]) : []).forEach((item) => {
    const entry = fields(item);
    if (entry && typeof entry.at === "number" && typeof entry.kind === "string" && typeof entry.detail === "string") {
      history.push({ at: entry.at, kind: entry.kind, detail: entry.detail });
    }
  });
  return history;
};

const readHomeSignal = (input: unknown): HomeSignalMemory => {
  const value = fields(input);
  return {
    hidden: isIdList(value?.hidden) ? value.hidden : [],
    rejected: isIdList(value?.rejected) ? value.rejected : [],
    trusted: isIdList(value?.trusted) ? value.trusted : [],
  };
};

const readInputsOn = (input: unknown): InputMemory | null => {
  const value = fields(input);
  if (!value) {
    return null;
  }
  const memory: Record<string, number | null> = {};
  Object.keys(value).forEach((key) => {
    const since = value[key];
    memory[key] = typeof since === "number" ? since : null;
  });
  return memory;
};

const readLauncher = (input: unknown): LauncherMemory => {
  const value = fields(input);
  return {
    pageShown: typeof value?.pageShown === "boolean" ? value.pageShown : null,
    saidHidden: value?.saidHidden === true,
    saidVisible: value?.saidVisible === true,
  };
};

const readTv = (input: unknown): TvMemory => {
  const value = fields(input);
  const answers = fields(value?.answers) || {};
  const inputs = fields(value?.inputs) || {};
  const on: Record<string, boolean> = {};
  Object.keys(inputs).forEach((key) => {
    on[key] = inputs[key] === true;
  });
  return {
    answers: answers as TvMemory["answers"],
    inputs: on,
    inputsReadable: typeof value?.inputsReadable === "boolean" ? value.inputsReadable : null,
    power: typeof value?.power === "string" ? value.power : "",
    type: typeof value?.type === "string" ? value.type : "",
  };
};

const readInput = (input: unknown): WatchedInput | null => {
  const value = fields(input);
  return value && (value.key === null || typeof value.key === "string") && typeof value.seenOn === "boolean"
    ? { key: value.key, seenOn: value.seenOn }
    : null;
};

const readSession = (input: unknown): WatcherSession | null => {
  const value = fields(input);
  if (
    !value ||
    value.version !== SESSION_VERSION ||
    !isIdList(value.apps) ||
    typeof value.leaving !== "boolean" ||
    typeof value.seen !== "boolean" ||
    !(value.watched === null || typeof value.watched === "string")
  ) {
    return null;
  }
  return {
    apps: value.apps,
    consoleUntil: typeof value.consoleUntil === "number" ? value.consoleUntil : 0,
    history: readHistory(value.history),
    homeSignal: readHomeSignal(value.homeSignal),
    inMemory: isIdList(value.inMemory) ? value.inMemory : [],
    input: readInput(value.input),
    inputsOn: readInputsOn(value.inputsOn),
    launcher: readLauncher(value.launcher),
    leaving: value.leaving,
    seen: value.seen,
    signalDrops: value.signalDrops === true,
    standby: value.standby === true,
    tv: readTv(value.tv),
    watched: value.watched,
  };
};

// Tizen 10 ends the background service while an app or HDMI input is on screen, then starts it
// again. The new process reads back what was open, so a restart is not mistaken for a power-on.
export const createWatcherSession = (storage: HomePreference | null, clock: BootClock) => {
  let saved = "";
  const bootedAt = () => {
    const uptime = clock.uptime();
    return uptime === null ? null : Math.round(clock.now() - uptime * MILLISECONDS_PER_SECOND);
  };
  const sameBoot = (value: Readonly<Record<string, unknown>>) => {
    const id = clock.bootId();
    if (id && typeof value.boot_id === "string") {
      return id === value.boot_id;
    }
    const at = bootedAt();
    return (
      at !== null && typeof value.booted_at === "number" && Math.abs(at - value.booted_at) <= BOOT_TIME_TOLERANCE_MS
    );
  };
  const slept = (value: Readonly<Record<string, unknown>>) => {
    const seconds = clock.suspended();
    return (
      value.standby === true ||
      (seconds !== null &&
        typeof value.suspended_s === "number" &&
        Math.abs(seconds - value.suspended_s) > MAX_CLOCK_DRIFT_SECONDS)
    );
  };
  return {
    restore(): RestoredSession | null {
      try {
        if (!storage?.exists(SESSION_KEY)) {
          return null;
        }
        const value = fields(JSON.parse(storage.getValue(SESSION_KEY)));
        const session = readSession(value);
        return value && session ? { ...session, current: sameBoot(value), slept: slept(value) } : null;
      } catch {
        return null;
      }
    },
    save(session: WatcherSession) {
      const next = JSON.stringify({
        apps: session.apps,
        consoleUntil: session.consoleUntil,
        history: session.history,
        homeSignal: session.homeSignal,
        inMemory: session.inMemory,
        input: session.input && { key: session.input.key, seenOn: session.input.seenOn },
        inputsOn: session.inputsOn,
        launcher: session.launcher,
        leaving: session.leaving,
        seen: session.seen,
        signalDrops: session.signalDrops,
        standby: session.standby,
        tv: session.tv,
        watched: session.watched,
      });
      if (!storage || next === saved) {
        return;
      }
      try {
        storage.setValue(
          SESSION_KEY,
          JSON.stringify({
            ...(JSON.parse(next) as WatcherSession),
            version: SESSION_VERSION,
            boot_id: clock.bootId(),
            booted_at: bootedAt(),
            suspended_s: clock.suspended(),
          }),
        );
        saved = next;
      } catch {
        // The watcher still works without a saved session. The next change tries again.
      }
    },
  };
};
