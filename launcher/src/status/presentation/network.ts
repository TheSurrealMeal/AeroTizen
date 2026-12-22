import type { NetworkSnapshot, WifiDetails } from "../../contracts/status";
import { FIXED_NAMES } from "../../shared/fixedNames";
import type { Translate } from "../../shared/i18n/createTranslations";

const NETWORK_STATES = {
  ethernet: { symbol: "ethernet", labelKey: "network.ethernet" },
  offline: { symbol: "offline", labelKey: "network.offline" },
  unknown: { symbol: "unknown", labelKey: "network.unavailable" },
  wifiUnknown: { symbol: "wifi", labelKey: "network.signalUnavailable" },
  wifiHigh: { symbol: "wifi", label: FIXED_NAMES.wifi },
  wifiMedium: { symbol: "wifiHigh", label: FIXED_NAMES.wifi },
  wifiLow: { symbol: "wifiLow", label: FIXED_NAMES.wifi },
} as const;

export const getNetworkPresentation = ({ kind, strength }: NetworkSnapshot) => {
  if (kind !== "wifi") {
    return NETWORK_STATES[kind];
  }
  if (strength === null) {
    return NETWORK_STATES.wifiUnknown;
  }
  if (strength > 0.66) {
    return NETWORK_STATES.wifiHigh;
  }
  if (strength > 0.33) {
    return NETWORK_STATES.wifiMedium;
  }
  return NETWORK_STATES.wifiLow;
};

const SIGNALS = {
  wifi: "network.signalStrong",
  wifiHigh: "network.signalMedium",
  wifiLow: "network.signalWeak",
} as const;

/** One line about the connection, for example "Connected to Home · Strong signal · 192.168.1.20". */
export const describeNetwork = (reading: NetworkSnapshot, { address, name }: WifiDetails, t: Translate) => {
  if (reading.kind === "ethernet") {
    return t("network.connectedCable");
  }
  if (reading.kind === "offline") {
    return t("network.notConnected");
  }
  if (reading.kind === "unknown") {
    return t("network.unavailable");
  }
  const { symbol } = getNetworkPresentation(reading);
  const signal = reading.strength !== null && symbol in SIGNALS ? t(SIGNALS[symbol as keyof typeof SIGNALS]) : null;
  return [name ? t("network.connectedTo", { name }) : t("network.connectedWifi"), signal, address]
    .filter(Boolean)
    .join(" · ");
};
