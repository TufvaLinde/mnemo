/** Messages between the background script and the panel (sidebar / settings page). */

import type { LlmErrorKind } from "./lib/llm";
import type { ProviderId } from "./lib/providers";

/** Everything the panel shows about the open tab. It lives in the background's memory only. */
export interface TabState {
  tabId: number;
  url: string;
  title: string;
  auto: boolean;
  /** Section you're reading now, and how far down the article you are (0–1). */
  position: number;
  progress: number;
  completed: number[];
  /** Every section heading, for the reading line. */
  outline: { position: number; heading: string; level: number }[];
  /** Sections whose recall eye is on the page, in order; questions only once you've opened it. */
  recall: { position: number; heading: string; opened: boolean; questions: string[] }[];
  lookedUp: { term: string; definition: string; explanation: string }[];
  terms: { name: string; definition: string }[];
  error: { message: string; kind?: LlmErrorKind } | null;
}

export type BackgroundMessage =
  | { type: "mnemo:get_state"; tabId: number }
  | { type: "mnemo:activate"; tabId: number }
  | { type: "mnemo:deactivate"; tabId: number }
  | { type: "mnemo:scroll_to"; tabId: number; key: string }
  | { type: "mnemo:disable_site"; tabId: number; host: string }
  | { type: "mnemo:connect"; provider: ProviderId; key: string; baseUrl: string | null }
  | { type: "mnemo:list_models" }
  | { type: "mnemo:trial_status" };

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

/** A connected account: the models it offers and the one mnemo picked. */
export interface ModelList {
  models: string[];
  model: string;
}
