import * as fs from "fs";

import type { DiagnosticsStorageHost } from "../diagnostics/service/openDiagnosticsStore";

import type { HomePreference } from "./createHomeMode";

const PRIVATE_DIRECTORY = "wgt-private";
const FILE_URI_PREFIX = "file://";
const ROUTING_FILENAME = "aerotizen-home-routing-v1.json";
const MAX_ROUTING_CHARACTERS = 4096;
const PRIVATE_FILE_MODE = 0o600;
const FILE_NOT_FOUND = "ENOENT";

const missing = (error: unknown) =>
  error !== null && typeof error === "object" && "code" in error && error.code === FILE_NOT_FOUND;

// Waiting for the storage can hold up the process for seconds on a TV that is waking up. This does not wait, and
// only the last value counts. A power cut can lose it.
const createBackgroundWriter = (path: string) => {
  let latest = "";
  let waiting = false;
  let writing = false;
  const write = () => {
    if (writing || !waiting) {
      return;
    }
    waiting = false;
    writing = true;
    const temporary = path + ".tmp";
    const done = () => {
      writing = false;
      write();
    };
    fs.writeFile(temporary, latest, { encoding: "utf8", mode: PRIVATE_FILE_MODE }, (error) => {
      if (error) {
        fs.unlink(temporary, done);
      } else {
        fs.rename(temporary, path, done);
      }
    });
  };
  return {
    write(value: string) {
      latest = value;
      waiting = true;
      write();
    },
    settle() {
      if (!waiting && !writing) {
        return;
      }
      waiting = false;
      try {
        const temporary = path + ".last";
        fs.writeFileSync(temporary, latest, { encoding: "utf8", mode: PRIVATE_FILE_MODE });
        fs.renameSync(temporary, path);
      } catch {
        // The next process starts from the value before.
      }
    },
  };
};

// Keep file and directory fsync before acknowledging a durable Home handoff. With `background`, a value may get lost.
const openHomeStore = (
  host: DiagnosticsStorageHost | null,
  ready: (store: HomePreference | null, failed: boolean) => void,
  filename = ROUTING_FILENAME,
  maxCharacters = MAX_ROUTING_CHARACTERS,
  background = false,
) => {
  if (!host?.filesystem?.resolve) {
    ready(null, false);
    return;
  }
  try {
    host.filesystem.resolve(
      PRIVATE_DIRECTORY,
      (directory) => {
        try {
          const uri = directory.toURI();
          if (uri.indexOf(FILE_URI_PREFIX + "/") !== 0) {
            throw new Error("Private storage URI unavailable");
          }
          const folder = decodeURIComponent(uri.slice(FILE_URI_PREFIX.length)).replace(/\/$/, "");
          const path = folder + "/" + filename;
          const writer = background ? createBackgroundWriter(path) : null;
          const store: HomePreference = {
            exists: () => {
              try {
                fs.statSync(path);
                return true;
              } catch (error) {
                if (missing(error)) {
                  return false;
                }
                throw error;
              }
            },
            getValue: () => {
              if (fs.statSync(path).size > maxCharacters) {
                throw new Error("Home mode file too large");
              }
              return fs.readFileSync(path, "utf8");
            },
            setValue: (_key, value) => {
              if (value.length > maxCharacters) {
                throw new Error("Home mode value too large");
              }
              if (writer) {
                writer.write(value);
                return;
              }
              const temporary = path + "." + Date.now() + "-" + Math.random().toString(16).slice(2);
              let failure: unknown = null;
              try {
                const descriptor = fs.openSync(temporary, "wx", PRIVATE_FILE_MODE);
                try {
                  fs.writeFileSync(descriptor, value, "utf8");
                  fs.fsyncSync(descriptor);
                } finally {
                  fs.closeSync(descriptor);
                }
                fs.renameSync(temporary, path);
                const parent = fs.openSync(folder, "r");
                try {
                  fs.fsyncSync(parent);
                } finally {
                  fs.closeSync(parent);
                }
              } catch (error) {
                failure = error;
              }
              try {
                fs.unlinkSync(temporary);
              } catch (error) {
                if (!missing(error) && !failure) {
                  failure = error;
                }
              }
              if (failure) {
                // Preserve the original Node filesystem error and its code.
                throw failure as Error;
              }
            },
            settle: () => writer?.settle(),
          };
          ready(store, false);
        } catch {
          ready(null, true);
        }
      },
      () => ready(null, true),
      "rw",
    );
  } catch {
    ready(null, true);
  }
};

export default openHomeStore;
