import type { SamsungHomeState } from "../contracts/tvCheck";

// Samsung's local API may also say whether Samsung Home is on screen, but not on every TV. An ID is
// believed only after it said "hidden" while the launcher itself was on screen.
export const SAMSUNG_HOME_IDS = ["com.samsung.tv.csfs", "com.samsung.tv.home.mainhub"] as const;
const CHECK_INTERVAL_MS = 2_000;
const CONFIRM_DELAY_MS = 600;
const OPEN_CONFIRMATIONS = 2;
const MAX_MISSING_REPLIES = 3;
const MAX_WRONG_REPLIES = 2;
const MISTAKE_WINDOW_MS = 15_000;
const MAX_MISTAKES = 3;

export interface HomeSignalMemory {
  /** Said "hidden" since the open app or input came on screen. */
  readonly hidden: readonly string[];
  /** Misread something else as Samsung Home, so never used again on this TV. */
  readonly rejected: readonly string[];
  readonly trusted: readonly string[];
}

type ReadStatus = (
  id: string,
  done: (status: { readonly visible: boolean } | null, unavailable: boolean) => void,
) => unknown;

const createHomeSource = (id: string, read: ReadStatus) => {
  let missing = 0;
  let wrong = 0;
  let mistakes = 0;
  let trusted = false;
  // Also said "visible" at some point, so its "hidden" means something.
  let seenOpen = false;
  // Said "hidden" since something was opened, so a later "visible" is a change.
  let hidden = false;
  let opened = 0;
  const isRejected = () => mistakes >= MAX_MISTAKES;
  const isUsable = () => missing < MAX_MISSING_REPLIES && wrong < MAX_WRONG_REPLIES && !isRejected();
  const isTrusted = () => trusted && isUsable();
  const describe = (): SamsungHomeState => {
    if (isRejected()) {
      return "misleading";
    }
    if (wrong) {
      return "always visible";
    }
    if (trusted) {
      return seenOpen ? "works" : "not seen open";
    }
    return missing ? "unknown" : "not asked";
  };
  const ask = (allowed: boolean, visit: (visible: boolean) => void, done: () => void) => {
    if (!allowed) {
      done();
      return;
    }
    read(id, (status, unavailable) => {
      if (status) {
        missing = 0;
        seenOpen = seenOpen || status.visible;
        visit(status.visible);
      } else if (unavailable) {
        missing += 1;
      }
      done();
    });
  };
  return {
    id,
    describe,
    isRejected,
    isTrusted,
    isHidden: () => hidden,
    isOpening: () => opened > 0,
    isOpen: () => opened >= OPEN_CONFIRMATIONS,
    remember(memory: HomeSignalMemory) {
      hidden = memory.hidden.indexOf(id) >= 0;
      trusted = memory.trusted.indexOf(id) >= 0;
      mistakes = memory.rejected.indexOf(id) >= 0 ? MAX_MISTAKES : 0;
    },
    begin() {
      hidden = false;
      opened = 0;
    },
    judge(mistaken: boolean) {
      if (opened >= OPEN_CONFIRMATIONS) {
        mistakes = mistaken ? mistakes + 1 : 0;
      }
    },
    learn(done: () => void) {
      const visit = (visible: boolean) => {
        trusted = !visible;
        wrong = visible ? wrong + 1 : 0;
      };
      ask(isUsable(), visit, done);
    },
    look(visit: (visible: boolean) => void, done: () => void) {
      ask(
        isTrusted(),
        (visible) => {
          if (seenOpen) {
            visit(visible);
          }
        },
        done,
      );
    },
    check(done: () => void) {
      const visit = (visible: boolean) => {
        hidden = hidden || !visible;
        opened = visible && hidden ? opened + 1 : 0;
      };
      ask(isTrusted(), visit, done);
    },
  };
};

// One request at a time: this also runs while a game is on screen.
const inTurn = <Item>(items: readonly Item[], visit: (item: Item, next: () => void) => void, done: () => void) => {
  const step = (index: number) => {
    if (index >= items.length) {
      done();
      return;
    }
    visit(items[index], () => step(index + 1));
  };
  step(0);
};

export const createHomeSignal = (read: ReadStatus, now: () => number) => {
  const sources = SAMSUNG_HOME_IDS.map((id) => createHomeSource(id, read));
  let current = "";
  let checkAt = 0;
  // What Samsung Home last came up over, and when.
  let last: { readonly at: number; readonly name: string } | null = null;
  return {
    describe: () => sources.map((source) => ({ id: source.id, state: source.describe() })),
    memory: (): HomeSignalMemory => ({
      hidden: sources.filter((source) => source.isHidden()).map(({ id }) => id),
      rejected: sources.filter((source) => source.isRejected()).map(({ id }) => id),
      trusted: sources.filter((source) => source.isTrusted()).map(({ id }) => id),
    }),
    /** Carries on with what an earlier process learned, and with what it had open. */
    resume(memory: HomeSignalMemory, name: string) {
      current = name;
      sources.forEach((source) => source.remember(memory));
    },
    /** The launcher is on screen, so Samsung Home must report itself hidden. */
    learn(done: () => void) {
      inTurn(sources, (source, next) => source.learn(next), done);
    },
    /** An app or input was opened. Going straight back to the last one means its Home press was a misreading. */
    begin(name: string) {
      if (last) {
        const mistaken = last.name === name && now() - last.at < MISTAKE_WINDOW_MS;
        sources.forEach((source) => source.judge(mistaken));
      }
      last = null;
      current = name;
      checkAt = 0;
      sources.forEach((source) => source.begin());
    },
    /** Whether Samsung Home is on screen now, or null when this TV does not say. */
    look(done: (open: boolean | null) => void) {
      let open: boolean | null = null;
      const visit = (visible: boolean) => {
        open = open || visible;
      };
      inTurn(
        sources,
        (source, next) => source.look(visit, next),
        () => done(open),
      );
    },
    /** Reports once Samsung Home has come up over what was opened. Early calls ask nothing. */
    check(done: (opened: boolean) => void) {
      if (now() < checkAt) {
        done(false);
        return;
      }
      checkAt = now() + CHECK_INTERVAL_MS;
      inTurn(
        sources,
        (source, next) => source.check(next),
        () => {
          const opened = sources.some((source) => source.isOpen());
          if (opened) {
            last = { at: now(), name: current };
          } else if (sources.some((source) => source.isOpening())) {
            checkAt = now() + CONFIRM_DELAY_MS;
          }
          done(opened);
        },
      );
    },
  };
};
