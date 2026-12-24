import { actions, outcomes } from "../shared/widget_observation.js";
import { REPORT_STEP_ORDER } from "./reports_analytics.js";

type Row = Record<string, string>;
const widgetFields = [
  "screen", "phase", "signal", "action", "attempt", "outcome", "reason", "ordinal", "widget_ms",
  "elapsed_ms", "visible_ms", "draft", "target", "transport", "duration_ms", "viewport",
  "statements", "scores_filled", "scores_total", "video_seconds", "media_error",
];
export const timelineQuery = `fields @timestamp, event, session_id, instance, response_seq, action_ref,
  step_id, ack_status, reason_code, action_code, observation_screen, server_duration_ms, correlation_id,
  ${widgetFields.join(", ")}
| filter event in ["widget_observation","run_step_action_liveness_ack","run_step_response"]
  and ispresent(session_id) and session_id != ""
| sort @timestamp asc`;

// Browser order and log ingestion time are separate clocks. Join only on a unique action reference.
export function timelines(rows: Row[]) {
  const sessions = new Map<string, Row[]>();
  for (const row of rows) {
    if (!sessions.has(row.session_id)) sessions.set(row.session_id, []);
    sessions.get(row.session_id)!.push(row);
  }
  const output = [];
  for (const session of sessions.values()) {
    const responses = session.filter(r => r.event === "run_step_response");
    const observations = session.filter(r => r.event === "widget_observation");
    if (!observations.length && !responses.some(r => r.observation_screen)) continue;
    const instances = [...new Set(observations.map(r => r.instance))];
    const refs = new Map<string,number>();
    function reference(r: Row) {
      if (!r.action_ref) return undefined;
      const key = (r.action || r.action_code) + "/" + r.action_ref;
      if (!refs.has(key)) refs.set(key,refs.size + 1);
      return refs.get(key);
    }
    const server = session.filter(r => r.event === "run_step_action_liveness_ack").map(ack => {
      const response = responses.find(r => r.correlation_id === ack.correlation_id);
      return {
        utc: ack["@timestamp"], seq: Number(ack.response_seq), link: reference(ack),
        step: REPORT_STEP_ORDER.find(s => s.id === ack.step_id)?.id ?? "other",
        screen: response?.observation_screen || undefined,
        action: actions.find(a => a === ack.action_code) ?? "other",
        status: ack.ack_status, outcome: outcomes.find(o => o === ack.reason_code),
        server_ms: response?.server_duration_ms ? Number(response.server_duration_ms) : undefined,
      };
    });
    const widgets = instances.map(instance => {
      let previous = 0;
      return observations.filter(r => r.instance === instance)
        .sort((a,b) => Number(a.ordinal) - Number(b.ordinal))
        .map(row => {
          const gap = Number(row.ordinal) - previous - 1;
          previous = Number(row.ordinal);
          return {
            seq: Number(row.response_seq), link: reference(row), gap: gap > 0 ? gap : undefined,
            ...Object.fromEntries(widgetFields.filter(key => row[key] !== undefined).map(key => [key, row[key]])),
          };
        });
    });
    output.push({session:output.length + 1, server, widgets});
  }
  return output;
}
