const MISMATCH_MS = 3_000;

interface LauncherAnswer {
  readonly running: boolean;
  readonly visible: boolean;
}

export interface LauncherMemory {
  /** What the launcher page last said about itself, or null when that is out of date. */
  readonly pageShown: boolean | null;
  /** The TV has reported the launcher off screen at least once, so "on screen" means something. */
  readonly saidHidden: boolean;
  readonly saidVisible: boolean;
}

// Whether the launcher itself is on screen. The TV normally says so. Tizen 10 knows some apps only by
// their store ID and calls them hidden by any other, and the launcher has no store ID. Where the TV
// does not know the launcher, or has never given the other answer, the launcher page's word counts.
export const createLauncherView = (now: () => number, onMisreported: () => void) => {
  let pageShown: boolean | null = null;
  let saidHidden = false;
  let saidVisible = false;
  let mismatchSince = 0;
  let misreported = false;
  return {
    memory: (): LauncherMemory => ({ pageShown, saidHidden, saidVisible }),
    /** Adds what an earlier process knew. Anything heard since then is newer. */
    resume(memory: LauncherMemory) {
      pageShown = pageShown === null ? memory.pageShown : pageShown;
      saidHidden = saidHidden || memory.saidHidden;
      saidVisible = saidVisible || memory.saidVisible;
    },
    /** From the launcher page, or false once another app is known to be on screen. */
    hearPage(shown: boolean | null) {
      if (shown !== pageShown) {
        pageShown = shown;
        mismatchSince = 0;
      }
    },
    /** The TV's answer about the launcher, corrected where it cannot be right. Null means no answer. */
    judge(answer: LauncherAnswer | null, unavailable: boolean): LauncherAnswer | null {
      if (!answer) {
        return unavailable ? { running: true, visible: pageShown === true } : null;
      }
      saidHidden = saidHidden || !answer.visible;
      saidVisible = saidVisible || answer.visible;
      const believable = answer.visible ? saidHidden : saidVisible;
      if (believable || pageShown === null || pageShown === answer.visible) {
        misreported = misreported && !believable;
        mismatchSince = 0;
        return answer;
      }
      mismatchSince = mismatchSince || now();
      if (!misreported && now() - mismatchSince < MISMATCH_MS) {
        return answer;
      }
      if (!misreported) {
        misreported = true;
        onMisreported();
      }
      return { running: answer.running, visible: pageShown };
    },
  };
};
