import type { DiagnosticsStorageHost } from "../diagnostics/service/openDiagnosticsStore";

const PRIVATE_DIRECTORY = "wgt-private";
// Measured on a 2026 U8000H: when its own copy of the service asks three times at once as it starts, the second question
// leads to nothing and the third one is answered.
const QUESTIONS_AT_ONCE = 3;
const ASK_AGAIN_MS = 2_000;
const MAX_REFUSALS = 4;

interface Directory {
  toURI(): string;
}

interface Waiter {
  done(directory: Directory): void;
  failed(): void;
}

interface FolderTimers<Timer> {
  clearTimeout(timer: Timer): void;
  setTimeout(callback: () => void, delay: number): Timer;
}

// The helper does not start to work before it has read its files. So the TV is asked about their folder until it
// answers, less and less often, and one answer serves everybody who waits for it.
export const createPrivateFolder = <Timer>(
  host: DiagnosticsStorageHost | null,
  timers: FolderTimers<Timer>,
): DiagnosticsStorageHost | null => {
  const filesystem = host?.filesystem;
  if (!filesystem?.resolve) {
    return null;
  }
  let folder: Directory | null = null;
  let waiters: readonly Waiter[] = [];
  let rounds = 0;
  let refusals = 0;
  let timer: Timer | undefined;
  const settle = (tell: (waiter: Waiter) => void) => {
    const waiting = waiters;
    waiters = [];
    rounds = 0;
    refusals = 0;
    if (timer !== undefined) {
      timers.clearTimeout(timer);
      timer = undefined;
    }
    waiting.forEach(tell);
  };
  const found = (directory: Directory) => {
    folder = folder || directory;
    settle((waiter) => waiter.done(directory));
  };
  const refused = () => {
    refusals += 1;
    if (!folder && refusals >= MAX_REFUSALS) {
      settle((waiter) => waiter.failed());
    }
  };
  const ask = () => {
    rounds += 1;
    timer = timers.setTimeout(ask, ASK_AGAIN_MS * rounds);
    for (let question = 0; question < QUESTIONS_AT_ONCE && waiters.length; question += 1) {
      try {
        filesystem.resolve?.(PRIVATE_DIRECTORY, found, refused, "rw");
      } catch {
        refused();
      }
    }
  };
  return {
    filesystem: {
      resolve(_path, done, failed) {
        if (folder) {
          done(folder);
          return;
        }
        waiters = waiters.concat({ done, failed });
        if (timer === undefined) {
          ask();
        }
      },
    },
  };
};
