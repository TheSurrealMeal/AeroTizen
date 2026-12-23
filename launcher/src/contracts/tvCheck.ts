import type { CompanionState } from "./homeWatcher";

export const TV_CHECK_SCHEMA_VERSION = 1;

/** One line of what happened. `detail` names apps and inputs by their IDs. */
export interface TvCheckEntry {
  readonly at: number;
  readonly detail: string;
  readonly kind: string;
}

/** Whether this TV says when Samsung Home is on screen. */
export type SamsungHomeState = "always visible" | "misleading" | "not asked" | "not seen open" | "unknown" | "works";

/** What the background helper knows about this TV, for the TV check page in Settings. */
export interface TvCheckReply {
  /** How the TV has answered questions about apps since the helper started. */
  readonly answers: {
    readonly answered: number;
    readonly average_ms: number;
    readonly missing: number;
    readonly slowest_ms: number;
  };
  /** How long the helper has been watching the screen. */
  readonly checking_s: number;
  /** The launcher's other helper, which takes over when the TV ends this one. Null on a TV that needs none. */
  readonly companion: CompanionState | null;
  readonly history: readonly TvCheckEntry[];
  /** Null when neither the helper nor the launcher page could read them. */
  readonly inputs: readonly { readonly key: string; readonly name: string; readonly on: boolean }[] | null;
  /** False when only the launcher page can read them, so not while a game is on screen. Null before the first try. */
  readonly inputs_readable: boolean | null;
  readonly mode: string;
  readonly platform: number;
  readonly samsung_home: readonly { readonly id: string; readonly state: SamsungHomeState }[];
  readonly schema_version: typeof TV_CHECK_SCHEMA_VERSION;
  /** Seconds since the TV was switched on, or null when it does not say. */
  readonly uptime_s: number | null;
}
