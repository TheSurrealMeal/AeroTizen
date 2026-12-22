import type { Store } from "../shared/state/createStore";

import type { IpControlPlatform, LearnIpControlResult } from "./ipControl";
import type { InputSource } from "./launcher";
import type { NativeHdmiHandoff } from "./nativeNavigation";

export type InputPlayback = "idle" | "opening" | "playing";

export interface InputsSnapshot {
  readonly playback: InputPlayback;
  readonly sources: readonly InputSource[];
  readonly visibleSources: readonly InputSource[];
}

export interface InputsPlatform {
  readonly canEmbed: boolean;
  hide(): void;
  readonly ipControl?: IpControlPlatform;
  isHidden(): boolean;
  readonly native: boolean;
  openNative(source: InputSource, hdmi: NativeHdmiHandoff | null): boolean;
  read(done: (sources: readonly InputSource[] | null) => void): () => void;
  readonly refreshBeforeHdmi: boolean;
  setSource(source: InputSource, done: () => void, failed: () => void): void;
  show(done: () => void, failed: () => void): void;
  subscribeHome(listener: () => void): () => void;
  subscribeKeys(listener: () => void): () => void;
  subscribeSources(listener: () => void): () => void;
  subscribeVisibility(listener: () => void): () => void;
}

export interface InputsService extends Store<InputsSnapshot> {
  alwaysVisible(source: InputSource): boolean;
  /**
   * For this long, a console that is on gets the screen, because it is what switched the TV on. `known` is the input
   * of one that is certainly on, for example "HDMI:1". With `delayMs`, it has to stay on for that long first.
   */
  awaitConsole(ms: number, known?: string | null, delayMs?: number): void;
  canLearnIpControlInput(): boolean;
  dispose(): void;
  hasRecognizedDevice(source: InputSource): boolean;
  isVisible(source: InputSource): boolean;
  label(source: InputSource, defaultLabel?: string): string;
  learnIpControlInput(): Promise<LearnIpControlResult>;
  leave(): void;
  load(done?: (success: boolean) => void): void;
  portName(source: InputSource): string;
  show(source: InputSource | null): void;
  start(): void;
}
