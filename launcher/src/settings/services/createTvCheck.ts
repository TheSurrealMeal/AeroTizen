import { HOME_WATCHER_PATHS } from "../../contracts/homeWatcher";
import type { TvCheckReply } from "../../contracts/tvCheck";
import { TV_CHECK_SCHEMA_VERSION } from "../../contracts/tvCheck";
import type { LauncherRuntime } from "../../platform/tizen/launcherRuntime";
import { appCatalog } from "../../shared/apps/appCatalog";
import { FIXED_NAMES } from "../../shared/fixedNames";
import type { Store } from "../../shared/state/createStore";
import { createStore } from "../../shared/state/createStore";

export interface TvCheckSnapshot {
  /** Why the background helper did not start, when the launcher knows. */
  readonly failure: string;
  /** App names by every ID that the helper can use for them. */
  readonly names: Readonly<Record<string, string>>;
  readonly reply: TvCheckReply | null;
  readonly status: "checking" | "failed" | "idle" | "ready";
}

export interface TvCheck extends Store<TvCheckSnapshot> {
  refresh(): void;
}

const isReply = (value: unknown): value is TvCheckReply =>
  value !== null &&
  typeof value === "object" &&
  "schema_version" in value &&
  value.schema_version === TV_CHECK_SCHEMA_VERSION &&
  "history" in value &&
  Array.isArray(value.history);

export const createTvCheck = (
  runtime: Pick<LauncherRuntime, "apps" | "config" | "homewatch">,
  lastFailure: () => string,
): TvCheck => {
  const store = createStore<TvCheckSnapshot>({ failure: "", names: {}, reply: null, status: "idle" });
  let latest = 0;
  const appNames = () => {
    const names: Record<string, string> = {
      "com.samsung.tv.csfs": "Samsung Home",
      "com.samsung.tv.home.mainhub": "Samsung Home (mainhub)",
      [runtime.config.APP_ID]: FIXED_NAMES.appName,
    };
    runtime.apps.getSnapshot().all.forEach(({ id, name }) => {
      [id, appCatalog.storeId(id), appCatalog.preloadedStoreId(id)].forEach((known) => {
        if (known && !names[known]) {
          names[known] = name;
        }
      });
    });
    return names;
  };
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    refresh() {
      const request = ++latest;
      const failed = () => {
        if (request === latest) {
          store.set({ failure: lastFailure(), names: {}, reply: null, status: "failed" });
        }
      };
      store.set({ ...store.getSnapshot(), status: "checking" });
      runtime.homewatch.request(
        HOME_WATCHER_PATHS.check,
        (reply) => {
          if (!isReply(reply)) {
            failed();
          } else if (request === latest) {
            store.set({ failure: "", names: appNames(), reply, status: "ready" });
          }
        },
        failed,
      );
    },
  };
};
