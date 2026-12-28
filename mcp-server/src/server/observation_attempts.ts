import { outcomes } from "../shared/widget_observation.js";

// Inputs are already grouped by server session. Never infer intent from a last screen,
// or pair an unlinked click with the next request by proximity.
type Row = Record<string, string>;
type Attempt = {
  widget: number; attempt: number; screen: string; phase: string; action: string;
  activation?: string; link?: number; dispatched: boolean; server?: string;
  received: boolean; expected?: string; rendered?: string; visible?: string; outcome: string;
  reason?: string; duration_ms?: number; laterVisibleAttempt?: number;
};

const starts = ["click", "disabled_press", "enter_submit"];
const stops = ["disabled_press", "submit_blocked", "debounced", "rate_locked", "transport_unavailable",
  "rejected", "not_advanced", "timeout", "call_failed", "not_ingested", "render_error"];

export function describeAttempts(
  observations: Row[], server: Row[], responses: Row[], reference: (row: Row) => number | undefined
) {
  const byRequest = new Map(responses.filter(row => row.correlation_id).map(row => [row.correlation_id, row]));
  const attempts: Attempt[] = [];
  const serverByLink = new Map<number, Row[]>();
  for (const row of server) {
    const link = reference(row);
    if (link !== undefined) serverByLink.set(link, [...(serverByLink.get(link) ?? []),row]);
  }
  const instances = [...new Set(observations.map(row => row.instance))];
  for (const [index, instance] of instances.entries()) {
    const rows = observations.filter(row => row.instance === instance)
      .sort((a,b) => Number(a.ordinal) - Number(b.ordinal));
    const groups = new Map<string, Row[]>();
    for (const row of rows) {
      if (!row.attempt) continue;
      if (!groups.has(row.attempt)) groups.set(row.attempt, []);
      groups.get(row.attempt)!.push(row);
    }
    const failures = new Map<string, {attempt: Attempt; ordinal: number}[]>();
    for (const [id, events] of groups) {
      const first = events[0];
      const activation = events.find(row => starts.includes(row.signal));
      const dispatch = events.find(row => row.signal === "dispatch");
      const action = (dispatch || first).action;
      const link = reference(dispatch || first);
      const matches = link === undefined ? [] : serverByLink.get(link) ?? [];
      const ack = matches.length === 1 ? matches[0] : undefined;
      const response = ack && byRequest.get(ack.correlation_id);
      const expected = response?.observation_screen || undefined;
      // Only accept the result that echoes this action and the server response sequence.
      const result = !ack || !dispatch ? [] : rows.filter(row =>
        Number(row.ordinal) > Number(dispatch.ordinal) && row.response_seq === ack.response_seq &&
        reference(row) === link);
      const render = result.find(row => row.signal === "rendered");
      const visible = render && result.find(row => row.signal === "result_visible" &&
        Number(row.ordinal) > Number(render.ordinal) && row.screen === render.screen);
      const failure = events.find(row => stops.includes(row.signal)) ??
        result.find(row => row.signal === "render_error");
      const received = events.find(row => row.signal === "received");
      const accepted = events.some(row => row.signal === "accepted");
      const mismatch = visible && expected && visible.screen !== expected;
      const confirmed = activation && ack?.ack_status === "accepted" && accepted && received &&
        visible && expected && !failure && !mismatch;
      const outcome = failure?.signal ?? (ack && ack.ack_status !== "accepted" ? "server_rejected" :
        mismatch ? "screen_mismatch" : confirmed ? "visible_response" : "unconfirmed");
      const duration = (failure || received)?.duration_ms;
      const attempt: Attempt = {
        widget: index + 1, attempt: Number(id), screen: first.screen, phase: first.phase, action,
        activation: activation?.signal, link, dispatched: !!dispatch, server: ack?.ack_status,
        received: !!received, expected, rendered: render?.screen, visible: visible?.screen, outcome,
        reason: outcomes.find(code => code === response?.rejection_detail) ||
          failure?.error_kind || failure?.outcome || outcomes.find(code => code === ack?.reason_code),
        duration_ms: duration ? Number(duration) : undefined,
      };
      attempts.push(attempt);
      // A repeated action in the same widget and phase is evidence of a later
      // visible response, not proof that the user's goal or submitted text was identical.
      if (!activation || !action || action === "other") continue;
      const key = [first.screen, first.phase, action].join("/");
      const prior = failures.get(key) ?? [];
      if (confirmed) {
        for (const earlier of prior) {
          if (earlier.ordinal < Number(first.ordinal)) earlier.attempt.laterVisibleAttempt = attempt.attempt;
        }
        failures.set(key, prior.filter(earlier => !earlier.attempt.laterVisibleAttempt));
      } else if (failure || mismatch) {
        prior.push({attempt, ordinal:Number((failure || visible)?.ordinal)});
        failures.set(key, prior);
      }
    }
  }
  return attempts;
}
