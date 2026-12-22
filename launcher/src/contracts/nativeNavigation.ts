import type { AppFailure, AppHandoff } from "./apps";

export interface NativeWatcher {
  request?(path: string, done?: (status: unknown) => void, failed?: AppFailure): void;
  watch(id: string, ready?: () => void, failed?: AppFailure): void;
}

export interface NativeHdmiHandoff {
  /** Nobody pressed anything, so the helper only gets a moment to answer. It hears about this input anyway. */
  readonly automatic?: boolean;
  /** The device is on by now, which the helper may not have read yet. */
  readonly deviceOn?: boolean;
  fallback(): void;
  readonly label: string;
  selectSource?(): Promise<boolean>;
  /** The launcher is still on screen well after the TV accepted. True means that this is taken care of. */
  unconfirmed?(): boolean;
}

export interface NativeNavigationCommands extends Required<
  Pick<AppHandoff, "prepareAppLaunch" | "resume" | "suspendForExternal">
> {
  openNativeViewer(source?: unknown, hdmi?: NativeHdmiHandoff | null): boolean;
  openSamsungHome(): void;
}

export interface NativeNavigation {
  readonly commands: NativeNavigationCommands;
  dispose(): void;
  start(): void;
}
