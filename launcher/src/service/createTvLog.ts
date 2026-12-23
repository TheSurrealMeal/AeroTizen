import { SAMSUNG_HOME_IDS } from "./createHomeSignal";
import type { InputReading } from "./createInputMonitor";

const MAX_CHANGES = 40;
const CHANGES_WINDOW_MS = 60_000;
// One missed reply is common while the TV is busy.
const SILENT_AFTER = 3;

const ANSWERS = {
  visible: { text: "is on screen", status: "confirmed", running: "on" },
  hidden: { text: "is running, not on screen", status: "unconfirmed", running: "on" },
  stopped: { text: "is not running", status: "unconfirmed", running: "off" },
  unknown: { text: "is not known to this TV", status: "unavailable", running: undefined },
  silent: { text: "gets no answer from the TV", status: "failed", running: undefined },
} as const;
type Answer = keyof typeof ANSWERS;

/** What the TV said last, so that a helper that the TV has restarted does not log it all over again. */
export interface TvMemory {
  readonly answers: Readonly<Record<string, string | undefined>>;
  readonly inputs: Readonly<Record<string, boolean>>;
  readonly inputsReadable: boolean | null;
  readonly power: string;
  readonly type: string;
}

interface AppAnswer {
  readonly running: boolean;
  readonly visible: boolean;
}

/** One fact, worded for the TV check page and in the terms that a log report lets through. */
export interface TvFact {
  readonly data: Readonly<Record<string, number | string | undefined>>;
  readonly detail: string;
  readonly event: "app.visibility" | "watcher.capability";
}

export const inputPort = (key: string | null) => (key ? Number(key.split(":")[1]) : undefined);

const isAnswer = (value: unknown): value is Answer =>
  typeof value === "string" && Object.prototype.hasOwnProperty.call(ANSWERS, value);

const answerOf = (status: AppAnswer | null, unavailable: boolean): Answer => {
  if (status) {
    if (status.visible) {
      return "visible";
    }
    return status.running ? "hidden" : "stopped";
  }
  return unavailable ? "unknown" : "silent";
};

// Keeps what the TV itself says, and only when an answer changes. A problem on one TV can rarely be
// reproduced on another, so this is the evidence for it.
export const createTvLog = (write: (fact: TvFact) => void, now: () => number) => {
  const answers: Record<string, Answer | undefined> = {};
  const silences: Record<string, number> = {};
  let inputs: Record<string, boolean> = {};
  let inputsReadable: boolean | null = null;
  let power = "";
  let type = "";
  let answered = 0;
  let missing = 0;
  let totalMs = 0;
  let slowestMs = 0;
  let windowAt = 0;
  let changes = 0;
  // An answer that keeps flipping must not push everything else out of the log.
  const add = (fact: TvFact) => {
    if (now() - windowAt > CHANGES_WINDOW_MS) {
      windowAt = now();
      changes = 0;
    }
    changes += 1;
    if (changes <= MAX_CHANGES) {
      write(fact);
    }
  };
  return {
    /** `followed` is true for what the helper acts on. Of the other apps, only the one on screen matters. */
    app(id: string, status: AppAnswer | null, unavailable: boolean, tookMs: number, followed: boolean) {
      const answer = answerOf(status, unavailable);
      if (answer === "silent") {
        missing += 1;
        silences[id] = (silences[id] || 0) + 1;
        if (silences[id] < SILENT_AFTER) {
          return;
        }
      } else {
        answered += 1;
        totalMs += tookMs;
        slowestMs = Math.max(slowestMs, tookMs);
        silences[id] = 0;
      }
      const before = answers[id];
      if (answer === before || (!followed && answer !== "visible" && before !== "visible")) {
        return;
      }
      answers[id] = answer;
      const { running, status: said, text } = ANSWERS[answer];
      const home = (SAMSUNG_HOME_IDS as readonly string[]).indexOf(id);
      add({
        detail: id + " " + text,
        event: "app.visibility",
        data: {
          action: home < 0 ? undefined : "samsung_home",
          app_id: id,
          code: answer === "silent" ? undefined : tookMs,
          line: home < 0 ? undefined : home + 1,
          reason: running,
          status: said,
        },
      });
    },
    /** The next answer about this app is news again, for example because it was just opened. */
    forget(id: string) {
      answers[id] = undefined;
    },
    /** Null when the TV does not tell a background service about its inputs. */
    inputs(readings: readonly InputReading[] | null) {
      if (!readings) {
        if (inputsReadable !== false) {
          add({
            detail: "inputs cannot be read by the helper",
            event: "watcher.capability",
            data: { action: "hdmi", status: "unavailable" },
          });
        }
        inputsReadable = false;
        // The next answer is news again, also when nothing has changed by then.
        inputs = {};
        return;
      }
      inputsReadable = true;
      readings.forEach(({ console, key, name, on }) => {
        if (inputs[key] !== on) {
          inputs[key] = on;
          const device = name && name.replace(/\s/g, "") !== key.replace(":", "") ? " " + name : "";
          add({
            detail: key + device + (on ? " is on" : " is off"),
            event: "watcher.capability",
            data: {
              action: "hdmi",
              line: inputPort(key),
              reason: on ? "on" : "off",
              status: console ? "confirmed" : "unconfirmed",
            },
          });
        }
      });
    },
    power(value: unknown) {
      const state = typeof value === "string" ? value : "unknown";
      if (state === power) {
        return;
      }
      power = state;
      const known = state === "on" ? "on" : "off";
      add({
        detail: "TV power is " + state,
        event: "watcher.capability",
        data: { action: "status", reason: state === "unknown" ? state : known },
      });
    },
    /** Whether the TV calls itself something else than before. */
    isNewType(value: string) {
      const isNew = value !== type;
      type = value;
      return isNew;
    },
    memory: (): TvMemory => ({ answers: { ...answers }, inputs: { ...inputs }, inputsReadable, power, type }),
    resume(memory: TvMemory) {
      Object.keys(memory.answers).forEach((id) => {
        const answer = memory.answers[id];
        answers[id] = isAnswer(answer) ? answer : undefined;
      });
      inputs = { ...memory.inputs };
      inputsReadable = memory.inputsReadable;
      power = power || memory.power;
      type = type || memory.type;
    },
    /** How the TV has answered since this process started. */
    stats: () => ({
      answered,
      average_ms: answered ? Math.round(totalMs / answered) : 0,
      missing,
      slowest_ms: slowestMs,
    }),
  };
};
