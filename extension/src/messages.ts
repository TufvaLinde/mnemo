/** Messages between the background script and the panel (sidebar / settings page). */

import type { LlmErrorKind } from "./lib/llm";

export interface TabState {
  tabId: number;
  url: string;
  title: string;
  auto: boolean;
  position: number;
  progress: number;
  completed: number[];
  error: { message: string; kind?: LlmErrorKind } | null;
}

export type BackgroundMessage =
  | { type: "mnemo:get_state"; tabId: number }
  | { type: "mnemo:activate"; tabId: number }
  | { type: "mnemo:deactivate"; tabId: number }
  | { type: "mnemo:scroll_to"; tabId: number; position: number }
  | { type: "mnemo:disable_site"; tabId: number; host: string }
  | { type: "mnemo:check_key"; key: string; provider: "anthropic" | "runware" }
  | { type: "mnemo:trial_status" }
  | { type: "mnemo:connect_stick"; url: string };

export type Broadcast =
  | { type: "mnemo:state"; state: TabState }
  | { type: "mnemo:inactive"; tabId: number }
  | { type: "mnemo:error"; tabId: number; message: string };

export interface TrialStatus {
  ok: boolean;
  used: number;
  limit: number;
  message?: string;
}
