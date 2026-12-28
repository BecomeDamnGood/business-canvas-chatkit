// Fixed vocabulary shared by the widget and the ingestion endpoint. Never send text.
export const phases = [
  "welcome", "business_name", "ready", "intro", "direction", "explanation",
  "suggestions", "collect", "compare", "scoring", "refine", "other", "blocked",
] as const;
export const reasons = ["time", "unclear", "technical", "exploring", "not_relevant", "later", "other"] as const;
export const signals = [
  "rendered", "result_visible", "enter_submit", "render_error", "missing_start", "observer_unavailable", "in_view",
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
  "missing_or_mismatched_suggestion_snapshot", "empty_first_suggestion", "older_epoch", "older_response_seq", "host_session_mismatch", "loading", "empty", "read_only", "other",
] as const;
// Keep internal routes out of the browser. Tested against ACTIONCODE_REGISTRY.
export const actions = [
  "ACTION_BIGWHY_ESCAPE_CONTINUE", "ACTION_BIGWHY_ESCAPE_FINISH_LATER",
  "ACTION_BIGWHY_EXPLAIN_ASK_3_QUESTIONS", "ACTION_BIGWHY_EXPLAIN_GIVE_EXAMPLE",
  "ACTION_BIGWHY_INTRO_EXPLAIN_IMPORTANCE", "ACTION_BIGWHY_INTRO_GIVE_EXAMPLE",
  "ACTION_BIGWHY_REFINE_ADJUST", "ACTION_BIGWHY_REFINE_CONFIRM",
  "ACTION_BIGWHY_SUGGESTIONS_CHOOSE_FOR_ME", "ACTION_COMPARE_PICK_SUGGESTION",
  "ACTION_COMPARE_PICK_USER", "ACTION_DREAM_ESCAPE_CONTINUE", "ACTION_DREAM_ESCAPE_FINISH_LATER",
  "ACTION_DREAM_EXPLAINER_CONTINUE", "ACTION_DREAM_EXPLAINER_FINISH_LATER",
  "ACTION_DREAM_EXPLAINER_NEXT_STEP", "ACTION_DREAM_EXPLAINER_REFINE_ADJUST",
  "ACTION_DREAM_EXPLAINER_REFINE_CONFIRM", "ACTION_DREAM_EXPLAINER_SUBMIT_SCORES",
  "ACTION_DREAM_INTRO_EXPLAIN_MORE", "ACTION_DREAM_INTRO_START_EXERCISE", "ACTION_DREAM_REFINE_CONFIRM",
  "ACTION_DREAM_REFINE_START_EXERCISE", "ACTION_DREAM_SUGGESTIONS_PICK_ONE",
  "ACTION_DREAM_SUGGESTIONS_START_EXERCISE", "ACTION_DREAM_SWITCH_TO_SELF",
  "ACTION_DREAM_WHY_GIVE_SUGGESTIONS", "ACTION_DREAM_WHY_START_EXERCISE",
  "ACTION_ENTITY_ESCAPE_CONTINUE", "ACTION_ENTITY_ESCAPE_FINISH_LATER", "ACTION_ENTITY_EXAMPLE_CONFIRM",
  "ACTION_ENTITY_EXAMPLE_REFINE", "ACTION_ENTITY_FORMULATE_FOR_ME", "ACTION_ENTITY_INTRO_EXPLAIN_MORE",
  "ACTION_ENTITY_INTRO_FORMULATE", "ACTION_ENTITY_SUGGESTIONS_CHOOSE_FOR_ME",
  "ACTION_PRESENTATION_CHANGE", "ACTION_PRESENTATION_ESCAPE_CONTINUE",
  "ACTION_PRESENTATION_ESCAPE_FINISH_LATER", "ACTION_PRESENTATION_MAKE",
  "ACTION_PRODUCTSSERVICES_CONFIRM", "ACTION_PURPOSE_CONFIRM_SINGLE", "ACTION_PURPOSE_ESCAPE_CONTINUE",
  "ACTION_PURPOSE_ESCAPE_FINISH_LATER", "ACTION_PURPOSE_EXAMPLES_ASK_3_QUESTIONS",
  "ACTION_PURPOSE_EXAMPLES_CHOOSE_FOR_ME", "ACTION_PURPOSE_EXPLAIN_ASK_3_QUESTIONS",
  "ACTION_PURPOSE_EXPLAIN_GIVE_EXAMPLES", "ACTION_PURPOSE_INTRO_EXPLAIN_MORE",
  "ACTION_PURPOSE_REFINE_ADJUST", "ACTION_PURPOSE_REFINE_CONFIRM", "ACTION_ROLE_ASK_GIVE_EXAMPLES",
  "ACTION_ROLE_ESCAPE_CONTINUE", "ACTION_ROLE_ESCAPE_FINISH_LATER",
  "ACTION_ROLE_EXAMPLES_CHOOSE_FOR_ME", "ACTION_ROLE_INTRO_EXPLAIN_MORE",
  "ACTION_ROLE_INTRO_GIVE_EXAMPLES", "ACTION_ROLE_REFINE_ADJUST", "ACTION_ROLE_REFINE_CONFIRM",
  "ACTION_RULES_ASK_EXPLAIN_MORE", "ACTION_RULES_ASK_GIVE_EXAMPLE", "ACTION_RULES_ASK_WRITE",
  "ACTION_RULES_CONFIRM_ALL", "ACTION_RULES_ESCAPE_CONTINUE", "ACTION_RULES_ESCAPE_FINISH_LATER",
  "ACTION_RULES_INTRO_EXPLAIN_MORE", "ACTION_RULES_INTRO_GIVE_EXAMPLE", "ACTION_RULES_INTRO_WRITE",
  "ACTION_RULES_REFINE_ADJUST", "ACTION_RULES_REFINE_CONFIRM", "ACTION_START",
  "ACTION_STEP0_META_RETURN", "ACTION_STEP0_READY_START", "ACTION_STRATEGY_ASK_3_QUESTIONS",
  "ACTION_STRATEGY_ASK_GIVE_EXAMPLES", "ACTION_STRATEGY_ASK_WRITE", "ACTION_STRATEGY_CONFIRM_SATISFIED",
  "ACTION_STRATEGY_CONSOLIDATE", "ACTION_STRATEGY_ESCAPE_CONTINUE",
  "ACTION_STRATEGY_ESCAPE_FINISH_LATER", "ACTION_STRATEGY_EXAMPLES_CHOOSE_FOR_ME",
  "ACTION_STRATEGY_FINAL_CONTINUE", "ACTION_STRATEGY_INTRO_EXPLAIN_MORE",
  "ACTION_STRATEGY_INTRO_FORMULATE", "ACTION_STRATEGY_QUESTIONS_EXPLAIN_MORE",
  "ACTION_STRATEGY_REFINE_EXPLAIN_MORE", "ACTION_TARGETGROUP_EXPLAIN_ASK_QUESTIONS",
  "ACTION_TARGETGROUP_INTRO_ASK_QUESTIONS", "ACTION_TARGETGROUP_INTRO_EXPLAIN_MORE",
  "ACTION_TARGETGROUP_POSTREFINE_ASK_QUESTIONS", "ACTION_TARGETGROUP_POSTREFINE_CONFIRM",
  "ACTION_TEXT_SUBMIT",
  "other",
] as const;
export type Phase = typeof phases[number];
export type Signal = typeof signals[number];
export type Reason = typeof reasons[number];
export const screens = [
  "welcome", "validation", "dream", "purpose", "bigwhy", "role", "entity",
  "strategy", "targetgroup", "productsservices", "rulesofthegame", "presentation",
] as const;
export type Screen = typeof screens[number];
export function observationScreen(step: unknown, mode: unknown): Screen | undefined {
  if (step === "step_0") return mode === "prestart" ? "welcome" : "validation";
  return screens.find(s => s === step && s !== "welcome" && s !== "validation");
}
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
