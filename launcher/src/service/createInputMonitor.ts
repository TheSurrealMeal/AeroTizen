import { isConsoleName } from "../shared/inputs/inputSources";

const VIDEO_SOURCE_PROPERTY = "VIDEOSOURCE";
const HDMI = "HDMI";
const READ_TIMEOUT_MS = 1_000;
const READ_PATIENCE_MS = 2_000;
const READ_ATTEMPTS = 2;
const MAX_REPORT_CHARACTERS = 4_096;

export interface InputMonitorHost {
  readonly systeminfo?: {
    getCapability?(key: string): unknown;
    getPropertyValue?(property: string, done: (value: unknown) => void, failed: () => void): void;
  };
}

interface InputClock<Timer> {
  clearTimeout(timer: Timer): void;
  now(): number;
  setTimeout(callback: () => void, delay: number): Timer;
}

/** When each device that is on came on, by input, for example {"HDMI:1": 1766350000000}. */
export type InputMemory = Readonly<Record<string, number | null>>;

/** What the TV says about one input. */
export interface InputReading {
  readonly console: boolean;
  readonly key: string;
  readonly name: string;
  readonly on: boolean;
}

interface InputDevice {
  readonly console: boolean;
  /** When this device came on, or null if it was already on at the first look. */
  readonly since: number | null;
}

type Devices = Readonly<Record<string, InputDevice>>;

const record = (value: unknown): Readonly<Record<string, unknown>> | null =>
  value !== null && typeof value === "object" ? (value as Readonly<Record<string, unknown>>) : null;
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);
const has = (devices: Devices, key: string) => Object.prototype.hasOwnProperty.call(devices, key);

export const inputKey = (type: unknown, port: unknown) =>
  type === HDMI && typeof port === "number" && isFinite(port) ? HDMI + ":" + String(port) : null;

// A device in standby is listed as disconnected, with its name. Some TVs flag its signal instead.
const readInputs = (value: unknown): InputReading[] | null => {
  const info = record(value);
  if (!info || (!Array.isArray(info.connected) && !Array.isArray(info.disconnected))) {
    return null;
  }
  const readings: InputReading[] = [];
  const add = (entries: unknown, connected: boolean) => {
    list(entries).forEach((item) => {
      const entry = record(item);
      const key = entry && inputKey(entry.type, entry.number);
      if (entry && key) {
        const name = typeof entry.editName === "string" ? entry.editName : "";
        readings.push({ key, name, console: isConsoleName(name), on: connected || entry.signal === true });
      }
    });
  };
  add(info.connected, true);
  add(info.disconnected, false);
  return readings;
};

/** The inputs as the launcher page sends them: a JSON list of names, numbers and whether each is on. */
export const readInputReport = (value: unknown): InputReading[] => {
  if (typeof value !== "string" || value.length > MAX_REPORT_CHARACTERS) {
    return [];
  }
  try {
    const entries = list(JSON.parse(value) as unknown).map(record);
    return (
      readInputs({
        connected: entries.filter((entry) => entry?.on === true),
        disconnected: entries.filter((entry) => entry?.on !== true),
      }) || []
    );
  } catch {
    return [];
  }
};

// Follows which HDMI devices are on. A console that wakes up can switch the TV to its own input
// (HDMI-CEC), which hides the launcher exactly as Samsung Home does.
export const createInputMonitor = <Timer>(
  host: InputMonitorHost | null,
  clock: InputClock<Timer>,
  report?: (readings: readonly InputReading[] | null) => void,
) => {
  const { now } = clock;
  let devices: Devices = {};
  let readings: readonly InputReading[] | null = null;
  // Whether this TV tells the background service about its inputs, or null before the first try.
  let answers: boolean | null = null;
  let known = false;
  let readAt = 0;
  // Everyone who waits for the reading that is under way.
  let waiters: (() => void)[] | null = null;
  const update = (inputs: readonly InputReading[]) => {
    const next: Record<string, InputDevice> = {};
    inputs.forEach(({ key, console, on }) => {
      if (on) {
        const since = known ? now() : null;
        next[key] = { console, since: has(devices, key) ? devices[key].since : since };
      }
    });
    devices = next;
    known = true;
  };
  // With several matches, the device that came on last.
  const find = (matches: (device: InputDevice) => boolean) =>
    Object.keys(devices)
      .filter((key) => matches(devices[key]))
      .sort((a, b) => (devices[b].since || 0) - (devices[a].since || 0))[0] || null;
  const consoleOn = () => find((device) => device.console);
  // `done` gets null when the TV takes too long. `late` gets an answer that comes after that.
  const read = (done: (inputs: InputReading[] | null) => void, late: (inputs: InputReading[]) => void) => {
    const system = host?.systeminfo;
    if (!system?.getPropertyValue) {
      done(null);
      return;
    }
    let waiting = true;
    let deadline: Timer | undefined;
    const finish = (value?: unknown) => {
      const inputs = readInputs(value);
      if (waiting) {
        waiting = false;
        if (deadline !== undefined) {
          clock.clearTimeout(deadline);
        }
        done(inputs);
      } else if (inputs) {
        late(inputs);
      }
    };
    try {
      system.getPropertyValue(VIDEO_SOURCE_PROPERTY, finish, () => finish());
    } catch {
      finish();
    }
    // Set after the call: just after standby the call itself can hold up this process for seconds, and
    // its answer comes right behind it.
    if (waiting) {
      deadline = clock.setTimeout(() => finish(), READ_TIMEOUT_MS);
    }
  };
  return {
    /**
     * Reads the inputs again. `done` is called once, also when the TV does not answer. A call during a
     * reading waits for that one, because two at once only slow the TV down.
     */
    refresh(done: () => void) {
      if (waiters) {
        waiters.push(done);
        return;
      }
      const startedAt = now();
      readAt = startedAt;
      waiters = [done];
      let open = true;
      const settle = (inputs: InputReading[] | null) => {
        if (inputs) {
          readings = inputs;
          update(inputs);
        }
        answers = answers || !!inputs;
        report?.(inputs);
        if (open) {
          open = false;
          const waiting = waiters || [];
          waiters = null;
          waiting.forEach((waiter) => waiter());
        }
      };
      const attempt = (left: number) => {
        read((inputs) => {
          const canRetry = left > 0 && now() - startedAt < READ_PATIENCE_MS && !!host?.systeminfo?.getPropertyValue;
          if (inputs || (open && !canRetry)) {
            settle(inputs);
          } else if (open) {
            attempt(left - 1);
          }
        }, settle);
      };
      attempt(READ_ATTEMPTS - 1);
    },
    /** What the launcher page read. It only counts on a TV that does not tell a background service. */
    learn(inputs: readonly InputReading[]) {
      if (!answers) {
        readings = inputs;
        update(inputs);
      }
    },
    /** The last reading, or null when nobody could read the inputs. */
    readings: () => readings,
    /** Whether the TV tells the background service itself, or null before the first try. */
    isReadable: () => answers,
    /** Which devices are on and since when, for a restarted service. Null when nobody knows. */
    memory: (): InputMemory | null => {
      if (!known) {
        return null;
      }
      const memory: Record<string, number | null> = {};
      Object.keys(devices).forEach((key) => {
        memory[key] = devices[key].since;
      });
      return memory;
    },
    resume(memory: InputMemory) {
      const next: Record<string, InputDevice> = {};
      Object.keys(memory).forEach((key) => {
        next[key] = { console: false, since: memory[key] };
      });
      devices = next;
      known = true;
    },
    /** After standby the last reading says nothing about what came on meanwhile. */
    forget() {
      devices = {};
      known = false;
      readAt = 0;
    },
    /** From now on it counts as read just now, so that nothing reads it while there is something better to do. */
    postpone() {
      readAt = now();
    },
    isOn: (key: string) => (known ? has(devices, key) : null),
    /** Whether a game console is on there. */
    isConsole: (key: string) => has(devices, key) && devices[key].console,
    age: () => now() - readAt,
    turnedOnWithin: (windowMs: number) => find(({ since }) => since !== null && now() - since <= windowMs),
    consoleOn,
    /** Null when the TV has not said. */
    isAnyOn: () => (known ? find(() => true) !== null : null),
    /** The device most likely on screen, or null when that would be a guess. */
    likelyOn: () => consoleOn() || (Object.keys(devices).length === 1 ? find(() => true) : null),
  };
};
