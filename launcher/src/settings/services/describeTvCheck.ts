import type { CompanionState } from "../../contracts/homeWatcher";
import type { SamsungHomeState, TvCheckReply } from "../../contracts/tvCheck";

const MAX_LINES = 26; // two columns that fit on the page, also when a few lines wrap
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const TIME_CHARACTERS = 8; // HH:MM:SS
const SAMSUNG_HOME_STATES: Readonly<Record<SamsungHomeState, string>> = {
  works: "reported",
  "not seen open": "hidden so far",
  "always visible": "always says it is open",
  misleading: "not reliable",
  "not asked": "not asked yet",
  unknown: "not reported",
};

const COMPANION_STATES: Readonly<Record<CompanionState, string>> = {
  ready: "a second one is ready",
  starting: "a second one is starting",
  missing: "no second one yet",
  failed: "the TV does not start a second one",
};

const PREFIXES: Readonly<Record<string, string>> = {
  blocked: "holding back: ",
  cancelled: "stopped: ",
  capability: "TV type: ",
  launch: "opening the launcher: ",
};

export interface TvCheckView {
  readonly facts: readonly { readonly name: string; readonly value: string }[];
  readonly lines: readonly {
    readonly id: string;
    readonly kind: string;
    readonly text: string;
    readonly time: string;
  }[];
}

const duration = (seconds: number) => {
  if (seconds < 2 * SECONDS_PER_MINUTE) {
    return seconds + " s";
  }
  const minutes = Math.round(seconds / SECONDS_PER_MINUTE);
  return minutes < 2 * MINUTES_PER_HOUR
    ? minutes + " min"
    : Math.floor(minutes / MINUTES_PER_HOUR) + " h " + (minutes % MINUTES_PER_HOUR) + " min";
};
const timeOf = (at: number) => new Date(at).toTimeString().slice(0, TIME_CHARACTERS);
const inputName = (key: string) => key.replace(/^HDMI:/, "HDMI ");
const spaceless = (text: string) => text.replace(/[\s:]/g, "");

// This page is for support, so its findings stay in English and readable in one photo.
export const describeTvCheck = (
  {
    answers,
    checking_s,
    companion,
    history,
    inputs,
    inputs_readable,
    mode,
    platform,
    samsung_home,
    uptime_s,
  }: TvCheckReply,
  names: Readonly<Record<string, string>>,
  version: string,
): TvCheckView => {
  const words = (text: string) =>
    text
      .split(" ")
      .map((word) => names[word] || inputName(word))
      .join(" ");
  const devices = inputs?.map(({ key, name, on }) => {
    const device = name && spaceless(name) !== spaceless(key) ? " " + name : "";
    return inputName(key) + device + ": " + (on ? "on" : "off");
  });
  const counts =
    answers.answered + " answers, " + answers.average_ms + " ms on average, slowest " + answers.slowest_ms + " ms, ";
  return {
    facts: [
      { name: "Version", value: version + " on Tizen " + platform },
      {
        name: "Helper",
        value:
          (mode === "watcher" ? "watching for " + duration(checking_s) : "not watching (" + mode + ")") +
          (companion ? ", " + COMPANION_STATES[companion] : "") +
          (uptime_s === null ? "" : ", TV on for " + duration(uptime_s)),
      },
      { name: "TV", value: counts + answers.missing + " missing" },
      {
        name: "HDMI",
        value:
          (devices?.join(", ") || "nothing listed") +
          (inputs_readable === false ? " (the helper cannot read the inputs itself)" : ""),
      },
      {
        name: "Samsung Home",
        value: samsung_home.map(({ id, state }) => id.split(".").pop() + " " + SAMSUNG_HOME_STATES[state]).join(", "),
      },
    ],
    // The newest line comes first, so a long list never pushes it off the page.
    lines: history
      .slice(-MAX_LINES)
      .map(({ at, detail, kind }, index) => ({
        id: at + ":" + index,
        kind,
        text: (PREFIXES[kind] || "") + words(detail),
        time: timeOf(at),
      }))
      .reverse(),
  };
};
