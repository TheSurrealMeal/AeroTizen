const FIRST_LOOK_DELAY_MS = 15_000;
const SECOND_LOOK_DELAY_MS = 5_000;
const LOOK_INTERVAL_MS = 30_000;
const MAX_ATTEMPTS = 3;

interface Dependencies {
  /** Asks the TV about the launcher page. The answer is null when there is none. */
  ask(done: (page: { readonly running: boolean; readonly visible: boolean } | null) => void): void;
  close(): void;
  /** Whether an app is on screen, with nothing that brings the launcher back in the next moment. */
  isBehindApp(): boolean;
  now(): number;
}

// Measured on a 2026 U8000H: with the launcher page open behind YouTube, the TV ended the page and both helpers at once
// after a while, and started nothing again. Without the page, it ended one helper at a time and started it again.
export const createPageCloser = ({ ask, close, isBehindApp, now }: Dependencies) => {
  let lookAt = 0;
  let wasOpen = false;
  let attempts = 0;
  return {
    /** Call this often. A short look into an app leaves the page open. */
    look() {
      if (!isBehindApp()) {
        lookAt = now() + FIRST_LOOK_DELAY_MS;
        wasOpen = false;
        attempts = 0;
        return;
      }
      if (now() < lookAt || attempts >= MAX_ATTEMPTS) {
        return;
      }
      lookAt = now() + LOOK_INTERVAL_MS;
      ask((page) => {
        const isOpen = !!page?.running && !page.visible && isBehindApp();
        if (isOpen && wasOpen) {
          attempts += 1;
          close();
        } else if (isOpen) {
          // Somebody may just be opening the launcher over the app.
          lookAt = now() + SECOND_LOOK_DELAY_MS;
        }
        wasOpen = isOpen;
      });
    },
  };
};
