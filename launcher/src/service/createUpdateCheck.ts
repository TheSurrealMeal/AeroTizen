const VERSION = /^\d+\.\d+\.\d+$/;
const VERSION_FIELD = /"version":\s*"(\d+\.\d+\.\d+)"/;

const versionOf = (build: unknown) => {
  const version =
    build !== null && typeof build === "object" ? (build as Readonly<Record<string, unknown>>).version : null;
  return typeof version === "string" && VERSION.test(version) ? version : null;
};

// An update replaces the files, but not the copies of this service that the TV had already started. Those would
// look after the launcher in the old way until the TV restarts.
export const createUpdateCheck = (build: unknown, readInstalled: () => string) => {
  const running = versionOf(build);
  return {
    /** What this process runs, or null in a package without a version. */
    running,
    /** Whether `version`, which the launcher page runs, is another one. */
    isOther: (version: unknown) =>
      running !== null && typeof version === "string" && VERSION.test(version) && version !== running,
    /** Whether another version has been installed since this process started. */
    isReplaced() {
      try {
        const installed = VERSION_FIELD.exec(readInstalled());
        return running !== null && !!installed && installed[1] !== running;
      } catch {
        return false;
      }
    },
  };
};
