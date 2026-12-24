import type { HomePreference } from "./createHomeMode";

const LIFE_SIGN_KEY = "aerotizen.helper-life.v1";
const BEAT_INTERVAL_MS = 60_000;
// The TV starts a helper that it ended within seconds. Longer than this, nobody has looked after the launcher.
const GAP_MS = 2 * BEAT_INTERVAL_MS;

export const LIFE_SIGN_FILENAME = "aerotizen-helper-life-v1.json";
export const MAX_LIFE_SIGN_CHARACTERS = 256;

export interface LifeClock {
  /** How long the TV has been awake since it was powered on. */
  awakeMs(): number;
  /** The kernel's ID for this power-on, or null when it is not readable. */
  bootId(): string | null;
  /** Memory that the TV has left for apps, or null when it does not say. */
  freeMemoryMb(): number | null;
  now(): number;
}

export interface LifeGap {
  /** The last sign of life. */
  readonly at: number;
  /** How long the TV has been awake since then. */
  readonly awakeMs: number;
  /** What the TV had left for apps at that time. */
  readonly freeMemoryMb: number | null;
  /** The TV asked that helper to stop, instead of just ending it. */
  readonly stopped: boolean;
}

// The TV ends a helper without a word. The time of its last sign of life is the only trace that it leaves.
export const createLifeSign = (storage: HomePreference | null, { awakeMs, bootId, freeMemoryMb, now }: LifeClock) => {
  let beatAt: number | null = null;
  const write = (stopped: boolean) => {
    try {
      storage?.setValue(
        LIFE_SIGN_KEY,
        JSON.stringify({
          at: now(),
          awake_ms: Math.round(awakeMs()),
          boot_id: bootId(),
          free_mb: freeMemoryMb(),
          stopped,
        }),
      );
    } catch {
      // Only the log misses something.
    }
  };
  return {
    /** Call this often. It writes once a minute. */
    beat() {
      if (beatAt === null || awakeMs() - beatAt >= BEAT_INTERVAL_MS) {
        beatAt = awakeMs();
        write(false);
      }
    },
    /** Since when no helper has been running before this one, or null when that is as usual, or after a power cut. */
    gap(): LifeGap | null {
      try {
        if (!storage?.exists(LIFE_SIGN_KEY)) {
          return null;
        }
        const last = JSON.parse(storage.getValue(LIFE_SIGN_KEY)) as Readonly<Record<string, unknown>> | null;
        if (typeof last?.at !== "number" || typeof last.awake_ms !== "number" || last.boot_id !== bootId()) {
          return null;
        }
        const since = awakeMs() - last.awake_ms;
        const free = last.free_mb;
        return since < GAP_MS
          ? null
          : {
              at: last.at,
              awakeMs: since,
              freeMemoryMb: typeof free === "number" ? free : null,
              stopped: last.stopped === true,
            };
      } catch {
        return null;
      }
    },
    stop() {
      write(true);
    },
  };
};
