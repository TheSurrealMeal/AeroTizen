import type { CompanionState, HelperRole } from "../contracts/homeWatcher";
import { HELPER_IDS } from "../contracts/homeWatcher";

// While the launcher page is not running, a Tizen 10 TV ends each background service ten minutes after it started, and
// every ten minutes after that.
const TV_CHECK_MS = 600_000;
// The other helper starts at least this long after this one, so that it still has this long to start this one again.
const APART_MS = 180_000;
const GONE_AFTER_MS = 15_000;
const START_WAIT_MS = 45_000;
const MAX_START_WAIT_MS = 600_000;
const FAILED_TRIES = 2;

export const HELLO_INTERVAL_MS = 5_000;

export type CompanionNews = "accepted" | "asked" | "gone" | "ready" | "refused";

export const isHelperRole = (value: unknown): value is HelperRole => value === "main" || value === "spare";

interface CompanionOptions {
  /** Milliseconds since this process started. Like the TV's own timer, it stands still in standby. */
  age(): number;
  readonly role: HelperRole;
  start(id: string, accepted: () => void, failed: (error?: unknown) => void): void;
  /** `count` is for how many seconds the other helper has been running or was there, or which try this is. */
  tell(news: CompanionNews, other: HelperRole, count: number, error?: unknown): void;
}

// The TV can end either helper at any time and does not always start it again. So the one that does the work looks
// after the other one, which takes over as soon as the port is free.
export const createCompanion = ({ age, role, start, tell }: CompanionOptions) => {
  const other: HelperRole = role === "main" ? "spare" : "main";
  let since = 0;
  let firstHeardAt = 0;
  let heardAt: number | null = null;
  let askedAt: number | null = null;
  let tries = 0;
  const isHere = () => heardAt !== null && age() - heardAt < GONE_AFTER_MS;
  const seconds = (milliseconds: number) => Math.max(0, Math.round(milliseconds / 1_000));
  return {
    other,
    /** This process took the port. The other helper says hello within a few seconds if it is there. */
    begin() {
      since = age();
      heardAt = null;
      askedAt = null;
      tries = 0;
    },
    /** A helper that waits for the port says that it is there, and how long it has been running. */
    hear(from: HelperRole, runningMs: number) {
      if (from !== other) {
        return;
      }
      if (heardAt === null) {
        firstHeardAt = age();
        // The TV usually starts the one that it has ended again within seconds. That is no news.
        if (age() - since >= GONE_AFTER_MS) {
          tell("ready", other, seconds(runningMs));
        }
      }
      heardAt = age();
      askedAt = null;
      tries = 0;
    },
    /** Starts the other helper when it is missing. Call this every now and then while the TV is on. */
    look() {
      if (isHere() || age() - since < GONE_AFTER_MS) {
        return;
      }
      if (heardAt !== null) {
        tell("gone", other, seconds(heardAt - firstHeardAt));
        heardAt = null;
      }
      const wait = Math.min(START_WAIT_MS * Math.pow(2, Math.max(0, tries - 1)), MAX_START_WAIT_MS);
      if ((askedAt !== null && age() - askedAt < wait) || age() % TV_CHECK_MS < APART_MS) {
        return;
      }
      askedAt = age();
      tries += 1;
      tell("asked", other, tries);
      start(
        HELPER_IDS[other],
        () => tell("accepted", other, tries),
        (error) => tell("refused", other, tries, error),
      );
    },
    state(): CompanionState {
      if (isHere()) {
        return "ready";
      }
      if (tries > FAILED_TRIES) {
        return "failed";
      }
      return tries ? "starting" : "missing";
    },
  };
};
