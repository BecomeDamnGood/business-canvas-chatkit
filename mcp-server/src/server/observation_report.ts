import { reasons, phases } from "../shared/widget_observation.js";

const screens = ["welcome", "dream", "validation"] as const;
const metrics = {
  observed: "ispresent(signal)",
  rendered: 'signal="rendered"',
  visible: 'signal="in_view" and target="card"',
  input: 'signal="focus_input"',
  drafted: 'signal="draft_started"',
  submitted: 'signal="dispatch" and action="ACTION_TEXT_SUBMIT"',
  disabled: 'signal="disabled_press"',
  blocked: 'signal in ["debounced","rate_locked","submit_blocked","transport_unavailable"]',
  rejected: 'signal in ["not_advanced","rejected"]',
  failure: 'signal in ["call_failed","not_ingested","timeout"]',
  uiError: 'signal in ["render_error","runtime_error","unhandled_rejection"]',
  slow: 'signal="received" and duration_ms>=5000',
  observerMissing: 'signal="observer_unavailable"',
  skipped: 'signal="render_skipped"',
  rateLimit: 'outcome="rate_limited" or signal="rate_locked"',
  timeOut: 'signal="timeout" or outcome="timeout"',
  videoEnded: 'signal="video_end"',
  video: 'signal="video_play"',
  mediaError: 'signal="video_error"',
  hidden: 'signal in ["hidden","pagehide"]',
  feedback: 'signal="feedback"',
  ...Object.fromEntries(reasons.map(r => ["reason_" + r, 'signal="feedback" and reason="' + r + '"'])),
};
const details = {
  welcome: {
    startBelow: 'signal="control_below_fold" and action="ACTION_START"',
    timeInView: 'signal="in_view" and target="time"',
    outcomesInView: 'signal="in_view" and target="outcomes"',
    missingStart: 'signal="missing_start"',
    startVisible: 'signal="control_in_view" and action="ACTION_START"',
    startEnabled: 'signal="control_enabled" and action="ACTION_START"',
    startClick: 'signal="click" and action="ACTION_START"',
    startDispatch: 'signal="dispatch" and action="ACTION_START"',
    startReceived: 'signal="received" and action="ACTION_START"',
  },
  validation: {
    phase_business_name: 'signal="rendered" and phase="business_name"',
    phase_ready: 'signal="rendered" and phase="ready"',
    readyDispatch: 'signal="dispatch" and action="ACTION_STEP0_READY_START"',
  },
  dream: {
    invalidScore: 'signal="score_invalid"',
    chooseForMe: 'signal="dispatch" and action="ACTION_DREAM_SUGGESTIONS_PICK_ONE"',
    askedHelp: 'signal="dispatch" and action="ACTION_DREAM_INTRO_EXPLAIN_MORE"',
    finishLater: 'signal="dispatch" and action in ["ACTION_DREAM_EXPLAINER_FINISH_LATER","ACTION_DREAM_ESCAPE_FINISH_LATER"]',
    scoring: 'signal="score_progress" and scores_total>0',
    scored: 'signal="score_progress" and scores_total>0 and scores_total=scores_filled',
    ...Object.fromEntries(phases.filter(p => !["welcome","business_name","ready"].includes(p))
      .map(p => ["phase_" + p, 'signal="rendered" and phase="' + p + '"'])),
  },
};

// Short aliases keep the three-screen query within the 10,000 character Insights limit.
const alias = {welcome: "w", validation: "v", dream: "d"} as const;

// One row per session, not per event. Avoid truncating a window with >10,000 observations.
export function observationQuery() {
  const fields = [
    'max(if(observation_screen="welcome",1,0)) as welcome_base',
    'max(if(observation_screen="validation",1,0)) as validation_base',
    'max(if(event="run_step_response" and ui_view_mode="interactive" and step_id in ["dream","purpose","bigwhy","role","entity","strategy","targetgroup","productsservices","rulesofthegame","presentation"],1,0)) as validation_further',
    'max(if(observation_screen="dream",1,0)) as dream_base',
    'max(if(event="run_step_response" and ui_view_mode="interactive",1,0)) as welcome_further',
    'max(if(event="run_step_response" and ui_view_mode="interactive" and step_id in ["purpose","bigwhy","role","entity","strategy","targetgroup","productsservices","rulesofthegame","presentation"],1,0)) as dream_further',
  ];
  for (const screen of screens) {
    const code = alias[screen];
    for (const [field, condition] of Object.entries({...metrics, ...details[screen]})) {
      fields.push(`max(if(s="${code}" and (${condition}),1,0)) as ${code}_${field}`);
    }
  }
  return 'filter event in ["widget_observation","run_step_response"] and ispresent(session_id) and session_id!=""\n| fields substr(screen,0,1) as s\n| stats ' +
    fields.join(",") + " by session_id";
}

export function summarizeObservations(rows: Record<string, string>[]) {
  return screens.map(screen => {
    const has = (row: Record<string,string>, field: string) => (row[screen + "_" + field] ?? row[alias[screen] + "_" + field]) === "1";
    const cohort = rows.filter(row => has(row, "base"));
    const stalled = cohort.filter(row => !has(row, "further"));
    const missing = (row: Record<string,string>) => !has(row, "observed");
    const flags: Record<string, (row: Record<string,string>) => boolean> = {
      base: () => true,
      noClientData: missing,
      ...Object.fromEntries(Object.keys({...metrics, ...details[screen]}).map(field =>
        [field, (row: Record<string,string>) => has(row, field)])),
      noReason: row => !has(row, "feedback"),
    };
    if (screen === "welcome") {
      flags.belowNotSeen = r => has(r,"startBelow") && !has(r,"startVisible");
      flags.visibleNoClick = r => has(r,"startEnabled") && !has(r,"startClick");
      flags.clickNoDispatch = r => has(r,"startClick") && !has(r,"startDispatch");
      flags.dispatchNoResponse = r => has(r,"startDispatch") && !has(r,"startReceived");
    } else {
      flags.draftNoSubmit = r => has(r,"drafted") && !has(r,"submitted");
      if (screen === "dream") flags.partialScoring = r => has(r,"scoring") && !has(r,"scored");
    }
    return { screen, counts: Object.entries(flags).map(([field, match]) => ({
      field, all: cohort.filter(match).length, withoutLaterStep: stalled.filter(match).length,
    })) };
  });
}
