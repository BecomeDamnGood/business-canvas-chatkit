// Fixed vocabulary shared by the widget and the ingestion endpoint. Never send text.
export const phases = [
  "welcome", "business_name", "ready", "intro", "direction", "explanation",
  "suggestions", "collect", "compare", "scoring", "refine", "other", "blocked",
] as const;
export const reasons = ["time", "unclear", "technical", "exploring", "not_relevant", "later", "other"] as const;
export const signals = [
  "rendered", "render_error", "missing_start", "observer_unavailable", "in_view",
  "control_below_fold", "control_in_view", "control_disabled", "control_enabled", "disabled_press", "click",
  "focus_input", "draft_started", "draft_cleared", "score_progress", "score_invalid",
  "submit_blocked", "dispatch", "received", "accepted", "not_advanced", "rejected",
  "render_skipped", "not_ingested", "timeout", "call_failed", "late_response", "transport_unavailable",
  "debounced", "rate_locked", "runtime_error", "unhandled_rejection",
  "video_play", "video_pause", "video_end", "video_wait", "video_error",
  "hidden", "resumed", "pagehide", "left_view", "visible_checkpoint",
  "screen_change", "feedback_open", "feedback",
] as const;
export const outcomes = [
  "rate_limited", "invalid_state", "state_not_advanced", "session_upgrade_required",
  "server_error", "timeout", "idempotency_replay", "contract_violation",
  "missing_action", "scores_incomplete", "view_missing", "content_missing",
  "older_epoch", "older_response_seq", "host_session_mismatch", "loading", "empty", "read_only", "other",
] as const;
export const actions = [
  "ACTION_START", "ACTION_STEP0_READY_START", "ACTION_STEP0_META_RETURN",
  "ACTION_TEXT_SUBMIT", "ACTION_COMPARE_PICK_USER", "ACTION_COMPARE_PICK_SUGGESTION",
  "ACTION_DREAM_INTRO_EXPLAIN_MORE", "ACTION_DREAM_INTRO_START_EXERCISE",
  "ACTION_DREAM_WHY_GIVE_SUGGESTIONS", "ACTION_DREAM_WHY_START_EXERCISE",
  "ACTION_DREAM_SUGGESTIONS_PICK_ONE", "ACTION_DREAM_SUGGESTIONS_START_EXERCISE",
  "ACTION_DREAM_REFINE_CONFIRM", "ACTION_DREAM_REFINE_START_EXERCISE",
  "ACTION_DREAM_ESCAPE_CONTINUE", "ACTION_DREAM_ESCAPE_FINISH_LATER",
  "ACTION_DREAM_SWITCH_TO_SELF", "ACTION_DREAM_EXPLAINER_CONTINUE",
  "ACTION_DREAM_EXPLAINER_FINISH_LATER", "ACTION_DREAM_EXPLAINER_REFINE_CONFIRM",
  "ACTION_DREAM_EXPLAINER_REFINE_ADJUST", "ACTION_DREAM_EXPLAINER_NEXT_STEP",
  "ACTION_DREAM_EXPLAINER_SUBMIT_SCORES", "other",
] as const;
export type Phase = typeof phases[number];
export type Signal = typeof signals[number];
export type Reason = typeof reasons[number];
export type Screen = "welcome" | "validation" | "dream";
export const errorClasses = ["TypeError", "RangeError", "SyntaxError", "ReferenceError", "Error", "AbortError",
  "TimeoutError", "SecurityError", "InvalidStateError", "NetworkError", "QuotaExceededError", "other"] as const;
export const errorKinds = ["null_access", "not_function", "not_defined", "resize_loop", "network",
  "timeout", "aborted", "script_error", "other"] as const;
export type Fault = {
  error_class?: typeof errorClasses[number];
  error_kind?: typeof errorKinds[number];
  source_kind?: "document" | "other" | "unknown";
  source_line?: number;
  source_column?: number;
  frames?: string;
};
export type Observation = Fault & {
  screen: Screen;
  phase: Phase;
  signal: Signal;
  response_seq: number;
  ordinal: number;
  widget_ms: number;
  action_ref?: number;
  elapsed_ms: number;
  visible_ms: number;
  draft: boolean;
  action?: typeof actions[number];
  reason?: Reason;
  outcome?: typeof outcomes[number];
  attempt?: number;
  duration_ms?: number;
  transport?: "bridge" | "callTool";
  statements?: number;
  scores_filled?: number;
  scores_total?: number;
  video_seconds?: number;
  media_error?: number;
  viewport?: "small" | "medium" | "large";
  target?: "card" | "headline" | "outcomes" | "time" | "input" | "video" | "prompt" | "scores" | "statements";
};

// Match only a known action and the existing random suffix, never a message or the full request id.
export function actionReference(id: string, action: string): number | undefined {
  if (!actions.some(code => code === action) || action === "other") return undefined;
  const match = /^ca_[0-9]{13}_(action_[a-z0-9_]+)_([a-z0-9]{8})$/.exec(id);
  return match && match[1] === action.toLowerCase() ? parseInt(match[2], 36) : undefined;
}
