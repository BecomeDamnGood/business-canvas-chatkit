import {
  errorClasses, type Fault, actions, actionReference, outcomes, type Signal, type Screen, type Observation, type Phase,
} from "../../src/shared/widget_observation.js";
import { observationLabels } from "./observation_copy.js";

type Details = Fault & Partial<Pick<Observation, "action" | "action_ref" | "target" | "attempt" | "outcome" | "duration_ms" |
  "transport" | "reason" | "statements" | "scores_total" | "scores_filled" | "video_seconds" | "media_error" | "viewport">>;
type View = {
  session: string; seq: number; screen: Screen; phase: Phase; started: number;
  intersecting: Set<Element>; visibleSince: number | null; visible: number; draft: boolean;
  cleanup: AbortController; seen: Set<string>; result?: Details; originRef?: number;
};

let current: View | undefined;
let instance = "";
let ordinal = 0;
let attempt = 0;
let enabled = true;
let pending: Observation[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let pendingSession = "";
const preference = "bsc.observations.off";
const clampMs = (ms: number) => Math.min(86400000, Math.max(0, Math.round(ms)));
const actionFor = (value: string) => actions.find(a => a === value) ?? "other";
const outcomeFor = (value: string) => outcomes.find(o => o === value) ?? "other";

// The host controls the embedded document's base URI. Use the service URL
// injected with the resource, even if the host replaces the <base> element.
export function observationEndpoint(service: string): URL | undefined {
  try {
    const url = new URL("/api/widget-observations", service);
    if (url.username || url.password) return;
    if (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) return url;
  } catch { /* Missing or unexpanded server configuration. */ }
}

// Never include messages, identifiers, URL paths or raw stacks in a measurement.
export function describeFault(error: unknown, event?: ErrorEvent): Fault {
  try {
    const err = error as Error | undefined;
    const message = String(err?.message || event?.message || (typeof error === "string" ? error : "")).slice(0, 512);
    const coordinate = (n?: number) => n && Number.isInteger(n) && n > 0 && n <= 9999999 ? n : undefined;
    const frames = String(err?.stack || "").slice(0, 8192).split("\n")
      .filter(line => /^\s*at |^[^\s@]*@/.test(line))
      .map(line => /:(\d{1,7}):(\d{1,7})\)?$/.exec(line))
      .filter(match => match != null).slice(0, 5).map(match => match![1] + ":" + match![2]).join(",");
    return {
      error_class: errorClasses.find(c => c === err?.name) ?? "other",
      error_kind: /ResizeObserver loop/i.test(message) ? "resize_loop"
        : /cannot (read|set) propert|is (null|undefined)/i.test(message) ? "null_access"
        : /not a function/i.test(message) ? "not_function"
        : /not defined/i.test(message) ? "not_defined"
        : /failed to fetch|networkerror|load failed/i.test(message) ? "network"
        : /timed? ?out/i.test(message) || err?.name === "TimeoutError" ? "timeout"
        : err?.name === "AbortError" ? "aborted" : /script error/i.test(message) ? "script_error" : "other",
      source_kind: !event?.filename ? "unknown" : event.filename === document.URL ? "document" : "other",
      source_line: coordinate(event?.lineno), source_column: coordinate(event?.colno),
      frames: frames || undefined,
    };
  } catch { return {error_class: "other", error_kind: "other"}; }
}

let failedDelivery: { session: string; first: number; last: number; status: number } | undefined;

async function deliver(session: string, observations: Observation[]): Promise<boolean> {
  if (!enabled || !observations.length) return false;
  try {
    const service = document.getElementById("observationControls")?.dataset.observationBase;
    const endpoint = observationEndpoint(service || "");
    if (!endpoint) {
      console.warn("[widget_observations] missing endpoint");
      return false;
    }
    const base_matches = observationEndpoint(document.baseURI)?.origin === endpoint.origin;
    const version = document.documentElement.dataset.uiVersion ?? "";
    const widget_version = /^v[0-9]{1,9}$/.test(version) ? version : undefined;
    const previous = failedDelivery;
    const previous_failure = previous?.session === session
      ? {first: previous.first, last: previous.last, status: previous.status} : undefined;
    const response = await fetch(endpoint.href, {
      method: "POST", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
      keepalive: observations.some(e => ["pagehide","hidden","runtime_error","unhandled_rejection","click","enter_submit","dispatch","result_visible"].includes(e.signal)),
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body: JSON.stringify({ session_id: session, instance, observations, base_matches, widget_version, previous_failure }),
    });
    if (response.status === 204) {
      if (previous_failure && failedDelivery === previous) failedDelivery = undefined;
      return true;
    }
    rememberFailure(response.status);
  } catch { rememberFailure(0); }
  return false;

  function rememberFailure(status: number) {
    if (!enabled || current?.session !== session) return;
    failedDelivery = {session, first: observations[0].ordinal, last: observations[observations.length - 1].ordinal, status};
    console.warn("[widget_observations] delivery failed", status);
  }
}

function flush() {
  clearTimeout(timer);
  timer = undefined;
  const batch = pending;
  pending = [];
  if (batch.length) void deliver(pendingSession, batch);
}

function sample(view: View, signal: Signal, details: Details): Observation {
  const now = performance.now();
  return {
    screen: view.screen, phase: view.phase, signal, response_seq: view.seq, ordinal: ++ordinal,
    widget_ms: clampMs(now), elapsed_ms: clampMs(now - view.started),
    visible_ms: clampMs(view.visible + (view.visibleSince === null ? 0 : now - view.visibleSince)),
    draft: view.draft, ...details,
  };
}

function record(view: View | undefined, signal: Signal, details: Details = {}) {
  if (!enabled || !view || ordinal >= 9999) return;
  if (pendingSession !== view.session) flush();
  pendingSession = view.session;
  pending.push(sample(view, signal, details));
  if (pending.length === 12 || ["hidden","pagehide","runtime_error","unhandled_rejection","call_failed","timeout"].includes(signal)) flush();
  else if (!timer) timer = setTimeout(flush, 150);
}

// Key by the actual DOM event, never by the most recent click or a time window.
type Activation = { attempt: number; action: NonNullable<Observation["action"]>; action_ref?: number };
const activations = new WeakMap<Event, Activation>();

function captureActivation(view: View, event: Event, action: Activation["action"],
  signal: "click" | "disabled_press" | "enter_submit") {
  const identity = { attempt: ++attempt, action, action_ref: Math.floor(Math.random() * 36 ** 8) };
  activations.set(event, identity);
  record(view, signal, identity);
}

// Preserve the existing wire format. Only an explicit activation can supply a suffix.
export function activationSuffix(event?: Event) {
  const ref = event && activations.get(event)?.action_ref;
  return ref === undefined ? undefined : ref.toString(36).padStart(8, "0");
}

export function observeBlock(value: string, event?: Event) {
  record(current, "submit_blocked", {...(event && activations.get(event)), outcome: outcomeFor(value)});
}

// Capture the original screen. A successful response may render a different step before acknowledgement.
export function observeAttempt(message: string, background: boolean, event?: Event) {
  const view = background || !enabled ? undefined : current;
  const activation = event && activations.get(event);
  const started = view ? performance.now() : 0;
  const id = view ? activation?.attempt ?? ++attempt : 0;
  const action = actionFor(message);
  let ref = activation?.action_ref;
  return (signal: Signal, outcome?: string, transport?: Observation["transport"], idForMatch?: string, error?: unknown) => {
    if (!view) return;
    if (idForMatch) ref = actionReference(idForMatch, action);
    record(view, signal, { ...(error !== undefined ? describeFault(error) : {}), action, action_ref: ref, attempt: id, duration_ms: clampMs(performance.now() - started),
      ...(outcome ? { outcome: outcomeFor(outcome) } : {}), ...(transport ? { transport } : {}) });
  };
}

export function observeInvalidScore() {
  record(current, "score_invalid");
}

export function observeRenderSkipped(reason: string) {
  record(current, "render_skipped", {outcome: outcomeFor(reason)});
}

function buttonAction(button: HTMLButtonElement) {
  const fixed: Record<string, string> = { send: "ACTION_TEXT_SUBMIT", btnStart: "ACTION_START",
    comparePickUser: "ACTION_COMPARE_PICK_USER", comparePickSuggestion: "ACTION_COMPARE_PICK_SUGGESTION" };
  return actionFor(button.dataset.bscActionCode || fixed[button.id] || "");
}

function watch(view: View) {
  const { signal } = view.cleanup;
  const once = (name: Signal, details: Details = {}) => {
    const key = name + JSON.stringify(details);
    if (view.seen.has(key)) return;
    view.seen.add(key);
    record(view, name, details);
  };
  const measure = () => {
    const visible = view.intersecting.size > 0 && document.visibilityState === "visible";
    if (visible && view.visibleSince === null) {
      view.visibleSince = performance.now();
      record(view, "in_view");
    } else if (!visible && view.visibleSince !== null) {
      view.visible += performance.now() - view.visibleSince;
      view.visibleSince = null;
      record(view, "left_view");
    }
    // A render alone is not proof of visibility. Exclude the persistent card shell.
    if (visible && view.result && Array.from(view.intersecting).some(el =>
      el instanceof HTMLButtonElement || (el.id === "prompt" && el.textContent?.trim()) ||
      el.id === "input" || el.id === "scoringPanel" || el.id === "statementsPanel" ||
      el.id === "presentationPreview")) {
      once("result_visible", view.result);
    }
    if (visible) for (const element of view.intersecting) {
      if (element instanceof HTMLButtonElement) {
        const action = buttonAction(element);
        once("control_in_view", {action});
        once(element.disabled ? "control_disabled" : "control_enabled", {action});
      } else {
        once("in_view", {target: targets.get(element)});
      }
    }
  };
  const targets = new Map<Element, Observation["target"]>();
  const selectors: Record<string, Observation["target"]> = {
    ".card": "card", ".card-headline": "headline", ".deliverables": "outcomes", ".meta-row": "time",
    "#input": "input", "#cardDesc video": "video", "#prompt": "prompt",
    "#scoringPanel": "scores", "#statementsPanel": "statements",
  };
  for (const [selector, name] of Object.entries(selectors)) {
    const element = document.querySelector(selector);
    if (element) targets.set(element, name);
  }
  const preview = document.getElementById("presentationPreview");
  const buttons = document.querySelectorAll<HTMLButtonElement>(".card button");
  if (view.screen === "welcome" && !document.querySelector('[data-bsc-action-role="start"]')) {
    once("missing_start");
  }
  if (typeof IntersectionObserver === "function") {
    const observer = new IntersectionObserver(entries => {
      if (signal.aborted) return;
      for (const entry of entries) {
        const button = entry.target instanceof HTMLButtonElement;
        const style = getComputedStyle(entry.target);
        if (entry.isIntersecting && entry.intersectionRect.width > 0 && entry.intersectionRect.height > 0 && entry.intersectionRatio >= (button ? 0.5 : 0.001) &&
            style.visibility === "visible" && style.opacity !== "0") view.intersecting.add(entry.target);
        else view.intersecting.delete(entry.target);
      }
      measure();
    }, { threshold: [0, 0.001, 0.5] });
    targets.forEach((_, el) => observer.observe(el));
    if (preview) observer.observe(preview);
    const changes = new MutationObserver(measure);
    buttons.forEach(el => {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0 && rect.top >= window.innerHeight && document.visibilityState === "visible") {
        once("control_below_fold", {action: buttonAction(el)});
      }
      observer.observe(el);
      changes.observe(el, { attributes: true, attributeFilter: ["disabled"] });
    });
    signal.addEventListener("abort", () => { observer.disconnect(); changes.disconnect(); });
  } else once("observer_unavailable");

  const capture = { signal, capture: true };
  document.addEventListener("visibilitychange", () => {
    measure();
    record(view, document.visibilityState === "visible" ? "resumed" : "hidden");
  }, {signal});
  window.addEventListener("pagehide", () => record(view, "pagehide"), {signal});
  window.addEventListener("error", event => { if (event instanceof ErrorEvent) record(view, "runtime_error", describeFault(event.error, event)); }, {signal});
  window.addEventListener("unhandledrejection", event => record(view, "unhandled_rejection", describeFault(event.reason)), {signal});
  for (const name of ["pointerdown", "click"]) {
    document.addEventListener(name, event => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(".card button") : null;
      if (!button || (name === "pointerdown") !== button.disabled) return;
      captureActivation(view, event, buttonAction(button), button.disabled ? "disabled_press" : "click");
    }, capture);
  }
  const input = document.querySelector<HTMLTextAreaElement>("#input");
  input?.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
      captureActivation(view, event, "ACTION_TEXT_SUBMIT", "enter_submit");
    }
  }, capture);
  input?.addEventListener("focus", () => once("focus_input"), {signal});
  input?.addEventListener("input", () => {
    const draft = Boolean(input.value.trim());
    if (draft === view.draft) return;
    view.draft = draft;
    record(view, draft ? "draft_started" : "draft_cleared");
  }, {signal});
  if (view.phase === "scoring") {
    const scores = Array.from(document.querySelectorAll<HTMLInputElement>(".scoreInput"));
    const progress = () => once("score_progress", {
      scores_total: scores.length, scores_filled: scores.filter(el => Number(el.value) >= 1 && Number(el.value) <= 10).length,
    });
    progress();
    document.getElementById("scoringClusters")?.addEventListener("input", progress, {signal});
  }
  const video = document.querySelector<HTMLVideoElement>("#cardDesc video");
  const media: Record<string, Signal> = {playing: "video_play", pause: "video_pause", ended: "video_end",
    waiting: "video_wait", error: "video_error"};
  for (const [event, name] of Object.entries(media)) {
    video?.addEventListener(event, () => record(view, name, {
      video_seconds: Math.min(10000, Math.floor(video.currentTime || 0)), media_error: video.error?.code ?? 0,
    }), {signal});
  }
  for (const seconds of [5, 15, 30, 60, 120]) {
    const timeout = setTimeout(() => {
      if (view.visibleSince !== null) record(view, "visible_checkpoint");
    }, seconds * 1000);
    signal.addEventListener("abort", () => clearTimeout(timeout));
  }
}

function controls(root: HTMLElement, view: View, lang: string) {
  const copy = observationLabels(lang);
  const label = document.createElement("label");
  const toggle = document.createElement("input");
  toggle.type = "checkbox";
  toggle.checked = enabled;
  label.append(toggle, " ", copy.disclosure);
  const panel = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = copy.question;
  const select = document.createElement("select");
  select.setAttribute("aria-label", copy.question);
  select.add(new Option("—", ""));
  for (const choice of copy.choices) select.add(new Option(choice.label, choice.reason));
  const send = document.createElement("button");
  send.type = "button";
  send.textContent = copy.send;
  send.disabled = true;
  select.onchange = () => { send.disabled = !select.value; };
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  panel.ontoggle = () => { if (panel.open) record(view, "feedback_open"); };
  send.onclick = async () => {
    const reason = copy.choices.find(c => c.reason === select.value)?.reason;
    if (!enabled || !reason || view !== current) return;
    send.disabled = select.disabled = true;
    flush();
    const sent = await deliver(view.session, [sample(view, "feedback", {reason})]);
    status.textContent = sent ? copy.thanks : copy.failed;
    if (!sent) send.disabled = select.disabled = false;
  };
  panel.append(summary, select, send, status);
  panel.hidden = !enabled;
  toggle.onchange = () => {
    enabled = toggle.checked;
    panel.hidden = !enabled;
    if (!enabled) {
      pending = [];
      failedDelivery = undefined;
      view.cleanup.abort();
    }
    try { sessionStorage.setItem(preference, enabled ? "0" : "1"); } catch { /* opaque sandbox */ }
    if (enabled) {
      view.cleanup = new AbortController();
      view.seen.clear();
      view.draft = false;
      view.started = performance.now();
      view.visible = 0;
      view.visibleSince = null;
      view.intersecting.clear();
      watch(view);
    }
  };
  root.replaceChildren(label, panel);
  root.hidden = false;
}

export function observeScreen(
  state: Record<string, unknown>, lang: string, screen?: Screen, phase: Phase = "other",
  statements?: number, error?: string
) {
  try {
    const root = document.getElementById("observationControls");
    if (!root || root.dataset.diagnostics === "off") return;
    const session = String(state.bootstrap_session_id || "");
    const seq = Number(state.response_seq);
    const ack = state.ui_action_liveness as Record<string, unknown> | undefined;
    const action = actionFor(String(ack?.action_code_echo || ""));
    const ref = actionReference(String(ack?.client_action_id_echo || ""), action);
    const origin = ref === undefined ? undefined : {action, action_ref: ref};
    const previous = current;
    if (previous?.visibleSince != null) {
      previous.visible += performance.now() - previous.visibleSince;
      previous.visibleSince = null;
    }
    previous?.cleanup.abort();
    current = undefined;
    if (previous && (previous.session !== session || previous.seq !== seq || previous.screen !== screen || previous.phase !== phase)) {
      record(previous, "screen_change");
      flush();
    }
    if (!screen || !/^bs_[a-f0-9-]{36}$/.test(session) || !Number.isInteger(seq) || seq < 1 || seq > 10000) {
      root.hidden = true;
      return;
    }
    if (!instance) {
      instance = crypto.randomUUID();
      enabled = navigator.doNotTrack !== "1" && !(navigator as Navigator & {globalPrivacyControl?: boolean}).globalPrivacyControl;
      try { if (sessionStorage.getItem(preference) === "1") enabled = false; } catch { /* opaque sandbox */ }
    }
    const same = previous && previous.session === session && previous.screen === screen &&
      previous.phase === phase && previous.seq === seq && previous.originRef === ref;
    const view: View = current = same ? previous : {
      screen, phase, session, seq, started: performance.now(), visibleSince: null, visible: 0,
      draft: false, cleanup: new AbortController(), intersecting: new Set<Element>(), seen: new Set<string>(),
    };
    view.originRef = ref;
    view.result = !error && ack?.ack_status === "accepted" && ack.state_advanced === true ? origin : undefined;
    if (same) {
      view.cleanup = new AbortController();
      view.intersecting.clear();
    } else {
      controls(root, view, lang);
    }
    if (!enabled) return;
    view.draft = Boolean(document.querySelector<HTMLTextAreaElement>("#input")?.value.trim());
    if (!same) record(view, error ? "render_error" : "rendered", {
      ...origin,
      viewport: window.innerWidth < 480 ? "small" : window.innerWidth < 768 ? "medium" : "large",
      ...(error ? { outcome: outcomeFor(error) } : {}),
      ...(statements !== undefined ? {statements: Math.min(10000, statements)} : {}),
    });
    watch(view);
  } catch { /* Measurements must never block the canvas. */ }
}
