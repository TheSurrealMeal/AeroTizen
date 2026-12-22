import { useEffect, useMemo } from "preact/hooks";

import { useStore } from "../../../shared/hooks/useStore";
import { useTranslation } from "../../../shared/i18n/useTranslation";
import { ChoiceOption } from "../../components/ChoiceOption/ChoiceOption";
import { ControlGroup } from "../../components/ControlGroup/ControlGroup";
import { SettingsField } from "../../components/SettingsField/SettingsField";
import { SettingsHint } from "../../components/SettingsHint/SettingsHint";
import { useSettingsEnvironment } from "../../hooks/useSettingsEnvironment";
import { describeTvCheck } from "../../services/describeTvCheck";

import styles from "./TvCheckSettings.module.css";

// What the TV tells the launcher, on one screen that a phone can photograph.
export const TvCheckSettings = ({ active }: { active: boolean }) => {
  const { drawer, services, updates } = useSettingsEnvironment();
  const { t } = useTranslation();
  const { refresh } = services.tvCheck;
  const { failure, names, reply, status } = useStore(services.tvCheck);
  const { installedVersion } = useStore(updates);
  const { category, expanded } = useStore(drawer);
  const shown = active && expanded && category === "check";
  const view = useMemo(
    () => (reply ? describeTvCheck(reply, names, installedVersion) : null),
    [reply, names, installedVersion],
  );
  useEffect(() => {
    if (shown) {
      refresh();
    }
  }, [shown, refresh]);
  return (
    <>
      <SettingsField title={t("settings.check.intro")}>
        <ControlGroup id="tv-check-actions">
          <ChoiceOption id="check:refresh" fill inline busy={status === "checking"} onSelect={refresh}>
            {t(status === "checking" ? "settings.check.checking" : "settings.check.refresh")}
          </ChoiceOption>
        </ControlGroup>
      </SettingsField>
      {status === "failed" && (
        <SettingsHint class={styles.failure} role="status">
          {t("settings.check.failed")} <code>{installedVersion + " " + failure}</code>
        </SettingsHint>
      )}
      {view && (
        <>
          <dl class={styles.facts} data-tv-check="facts">
            {view.facts.map(({ name, value }) => (
              <div key={name} class={styles.fact}>
                <dt class={styles.name}>{name}</dt>
                <dd class={styles.value}>{value}</dd>
              </div>
            ))}
          </dl>
          <ol class={styles.lines} data-tv-check="lines">
            {view.lines.map(({ id, kind, text, time }) => (
              <li key={id} class={styles.line} data-kind={kind}>
                <time class={styles.time}>{time}</time>
                <span class={styles.text}>{text}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </>
  );
};
