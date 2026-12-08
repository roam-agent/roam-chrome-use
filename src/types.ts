/**
 * Shared types for the roam-chrome-use package.
 */

/** Raw persisted configuration (fields may be empty = use platform defaults). */
export interface ChromeConfig {
  /** CDP debugging port for Chrome. */
  port: number;
  /** Chrome user-data-dir. Empty string means the platform default Chrome profile dir. */
  dataDir: string;
  /** Path to the Chrome executable. Empty string means auto-detect. */
  chromePath: string;
}

/** Fully resolved configuration with all defaults applied. */
export interface EffectiveConfig {
  port: number;
  dataDir: string;
  chromePath: string | null;
}

/** A browser-level page target as reported by /json/list. */
export interface TabInfo {
  /** CDP target id. */
  id: string;
  /** Position among page targets (0-based). */
  index: number;
  title: string;
  url: string;
  active: boolean;
}

/** Response of GET /json/version. */
export interface CdpVersionInfo {
  browser: string;
  protocolVersion: string;
  /** Browser-level WebSocket endpoint (used for Target.* commands). */
  webSocketDebuggerUrl: string;
  [key: string]: string;
}

/** Raw page target from /json/list before normalization. */
export interface CdpTarget {
  id?: string;
  type?: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
  [key: string]: unknown;
}