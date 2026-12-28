import type { RequestTrace } from "./request_trace.js";
import { sessionRef } from "./shared_session_store.js";
import { emitUsageAnalyticsEvents } from "../handlers/run_step_response.js";
import { actionReference, observationScreen } from "../shared/widget_observation.js";
import { readFileSync } from "node:fs";

import {
  getDefaultState,
  normalizeState,
} from "../core/state.js";
import { safeString } from "../server_safe_string.js";

import {
  enforceRunStepViewContractGuard,
} from "../handlers/turn_contract.js";
import {
  attachBootstrapDiagnostics,
  attachIdempotencyDiagnostics,
  nextBootstrapResponseSeq,
  registerBootstrapSnapshot,
} from "./ordering_parity.js";
import {
  VERSION,
  getRunStep,
  parsePositiveInt,
} from "./server_config.js";
import {
  classifyRunStepExecutionError,
  logStructuredEvent,
  resolveContractIdFromRecord,
} from "./observability.js";
import { markIdempotencyCompleted, releaseIdempotency } from "./idempotency_registry.js";
import { buildModelSafeResult } from "./run_step_model_result.js";
import {
  attachActionLivenessToResult,
  buildActionLivenessContract,
  buildRunStepContext,
  classifyActionLivenessFailureClass,
  hasStateAdvancedByResponseSeq,
  type RunStepHandlerArgs,
  readIncomingOrdering,
  type ActionAckStatus,
  type ActionLivenessContract,
} from "./run_step_transport_context.js";
import {
  createIdempotencyTracker,
  preflightIdempotency,
  type RunStepTransportResult,
} from "./run_step_transport_idempotency.js";
import { preflightStalePayload } from "./run_step_transport_stale.js";
import { injectUiVersion, injectWidgetBase } from "./locale_resolution.js";

function loadUiHtml(baseUrl = ""): string {
  try {
    const raw = readFileSync(new URL("../../ui/step-card.bundled.html", import.meta.url), "utf-8");
    return injectWidgetBase(injectUiVersion(raw), baseUrl)
      .replace("__BSC_DIAGNOSTICS__", process.env.WIDGET_DIAGNOSTICS === "0" ? "off" : "on");
  } catch (e) {
    console.error("[loadUiHtml] Failed:", e);
    return "<html><body>UI not available</body></html>";
  }
}

function toRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeStructuredContentMeta(params: {
  step?: unknown;
  specialist?: unknown;
}): { step: string; specialist: string } {
  const step = safeString(params.step ?? "unknown").trim() || "unknown";
  const specialist = safeString(params.specialist ?? "unknown").trim() || "unknown";
  return { step, specialist };
}

function resolveStructuredContentMetaFromWidgetResult(
  widgetResult: Record<string, unknown>,
  fallbacks: { step?: unknown; specialist?: unknown } = {}
): { step: string; specialist: string } {
  const state = toRecord(widgetResult.state);
  return normalizeStructuredContentMeta({
    step: state.current_step ?? widgetResult.current_step_id ?? fallbacks.step,
    specialist: widgetResult.active_specialist ?? fallbacks.specialist,
  });
}

function buildStructuredContentResult(widgetResult: Record<string, unknown>): Record<string, unknown> {
  // OpenAI Apps data-minimalisatie: structuredContent blijft model-safe.
  // Rijke payload gaat uitsluitend via _meta.widget_result (component-only).
  return buildModelSafeResult(widgetResult);
}

function resolveIdempotencyEarlyLiveness(
  widgetResult: Record<string, unknown>
): { ack_status: ActionAckStatus; reason_code: string } {
  const state = toRecord(widgetResult.state);
  const error = toRecord(widgetResult.error);
  const outcome = safeString(state.idempotency_outcome || widgetResult.idempotency_outcome).trim().toLowerCase();
  const errorType = safeString(error.type).trim().toLowerCase();
  if (outcome === "replay") {
    return { ack_status: "dropped", reason_code: "idempotency_replay" };
  }
  if (errorType === "idempotency_inflight") {
    return { ack_status: "rejected", reason_code: "idempotency_inflight" };
  }
  if (errorType === "idempotency_conflict") {
    return { ack_status: "rejected", reason_code: "idempotency_conflict" };
  }
  return {
    ack_status: "rejected",
    reason_code: errorType || "idempotency_preflight_rejected",
  };
}

function logActionLivenessDispatch(params: {
  context: ReturnType<typeof buildRunStepContext>;
  incomingOrdering: ReturnType<typeof readIncomingOrdering>;
}): void {
  const { context, incomingOrdering } = params;
  logStructuredEvent(
    "info",
    "run_step_action_liveness_dispatch",
    {
      correlation_id: context.correlationId,
      trace_id: context.traceId,
      session_id: incomingOrdering.sessionId || context.normalizedBootstrapSessionId,
      step_id: context.stepIdStr || "step_0",
      contract_id: resolveContractIdFromRecord({ state: context.stateForTool }),
    },
    {
      action_code: context.action,
      client_action_id: context.clientActionId,
      action_ref: actionReference(context.clientActionId, context.action),
      dispatch_count: 1,
      bootstrap_session_id: incomingOrdering.sessionId || context.normalizedBootstrapSessionId,
      bootstrap_epoch: incomingOrdering.epoch || context.normalizedBootstrapEpoch,
      response_seq: incomingOrdering.responseSeq,
      host_widget_session_id: incomingOrdering.hostWidgetSessionId || context.hostWidgetSessionId,
    }
  );
}

function logActionLivenessOutcome(params: {
  context: ReturnType<typeof buildRunStepContext>;
  stepId: string;
  contractId: string;
  incomingOrdering: ReturnType<typeof readIncomingOrdering>;
  outgoingOrdering?: {
    sessionId: string;
    epoch: number;
    responseSeq: number;
    hostWidgetSessionId: string;
  };
  liveness: ActionLivenessContract;
}): void {
  const { context, liveness, incomingOrdering, outgoingOrdering } = params;
  const failureClass = classifyActionLivenessFailureClass(liveness);
  const shared = {
    action_code: liveness.action_code_echo,
    client_action_id: liveness.client_action_id_echo,
    ack_status: liveness.ack_status,
    state_advanced: liveness.state_advanced,
    reason_code: liveness.reason_code,
    failure_class: failureClass,
    bootstrap_session_id: outgoingOrdering?.sessionId || incomingOrdering.sessionId || context.normalizedBootstrapSessionId,
    bootstrap_epoch: outgoingOrdering?.epoch || incomingOrdering.epoch || context.normalizedBootstrapEpoch,
    response_seq: outgoingOrdering?.responseSeq || incomingOrdering.responseSeq,
    host_widget_session_id: outgoingOrdering?.hostWidgetSessionId || incomingOrdering.hostWidgetSessionId || context.hostWidgetSessionId,
  };
  const baseContext = {
    correlation_id: context.correlationId,
    trace_id: context.traceId,
    session_id: shared.bootstrap_session_id,
    step_id: params.stepId || "step_0",
    contract_id: params.contractId,
  };
  logStructuredEvent("info", "run_step_action_liveness_ack", baseContext, {
    ...shared,
    action_ref: actionReference(context.clientActionId, context.action),
    ack_count: 1,
  });
  if (liveness.state_advanced) {
    logStructuredEvent("info", "run_step_action_liveness_advance", baseContext, {
      ...shared,
      advance_count: 1,
    });
  } else {
    logStructuredEvent("warn", "run_step_action_liveness_explicit_error", baseContext, {
      ...shared,
      explicit_error_count: 1,
    });
  }
}

/** Shared run_step logic for MCP tool and POST /run_step (local testing). */
async function runStepHandler(args: RunStepHandlerArgs, trace?: RequestTrace): Promise<{ structuredContent: Record<string, unknown>; meta?: Record<string, unknown> }> {
  const context = buildRunStepContext(args);
  let incomingOrdering = readIncomingOrdering(context.stateForTool);
  const idempotencyTracker = createIdempotencyTracker(context);
  const nowMs = Date.now();
  logActionLivenessDispatch({ context, incomingOrdering });

  trace?.bind(incomingOrdering.sessionId || context.normalizedBootstrapSessionId);
  trace?.mark("idempotency_check");
  const idempotencyPreflight = await preflightIdempotency({
    context,
    incomingOrdering,
    nowMs,
    tracker: idempotencyTracker,
  });
  if (idempotencyPreflight) {
    const preflightWidgetResult = toRecord(toRecord(idempotencyPreflight.meta).widget_result);
    const preflightLiveness = resolveIdempotencyEarlyLiveness(preflightWidgetResult);
    const livenessContract = buildActionLivenessContract(context, {
      ack_status: preflightLiveness.ack_status,
      state_advanced: false,
      reason_code: preflightLiveness.reason_code,
    });
    const enrichedWidgetResult =
      Object.keys(preflightWidgetResult).length > 0
        ? attachActionLivenessToResult(preflightWidgetResult, livenessContract)
        : preflightWidgetResult;
    const structuredMeta = resolveStructuredContentMetaFromWidgetResult(enrichedWidgetResult, {
      step: context.currentStepId || "step_0",
      specialist: "",
    });
    const enriched = {
      structuredContent: {
        ...toRecord(idempotencyPreflight.structuredContent),
        meta: structuredMeta,
        result: buildStructuredContentResult(enrichedWidgetResult),
      },
      meta: {
        ...toRecord(idempotencyPreflight.meta),
        widget_result: enrichedWidgetResult,
      },
    };
    logActionLivenessOutcome({
      context,
      stepId: safeString(preflightWidgetResult.current_step_id || context.currentStepId) || "step_0",
      contractId: resolveContractIdFromRecord(preflightWidgetResult),
      incomingOrdering,
      liveness: livenessContract,
      outgoingOrdering: {
        sessionId: safeString((preflightWidgetResult.state as Record<string, unknown> | undefined)?.bootstrap_session_id || incomingOrdering.sessionId),
        epoch: parsePositiveInt((preflightWidgetResult.state as Record<string, unknown> | undefined)?.bootstrap_epoch || incomingOrdering.epoch),
        responseSeq: parsePositiveInt((preflightWidgetResult.state as Record<string, unknown> | undefined)?.response_seq || incomingOrdering.responseSeq),
        hostWidgetSessionId: safeString(
          (preflightWidgetResult.state as Record<string, unknown> | undefined)?.host_widget_session_id ||
            incomingOrdering.hostWidgetSessionId ||
            context.hostWidgetSessionId
        ),
      },
    });
    return enriched;
  }

  trace?.mark("stale_check");
  const stalePreflight = await preflightStalePayload({
    context,
    incomingOrdering,
    nowMs,
    tracker: idempotencyTracker,
  }).catch(async (error) => {
    if (idempotencyTracker) {
      await releaseIdempotency({
        registryKey: idempotencyTracker.registryKey,
        requestHash: idempotencyTracker.requestHash,
      });
    }
    throw error;
  });
  if (stalePreflight.earlyResponse) {
    const staleWidgetResult = toRecord(toRecord(stalePreflight.earlyResponse.meta).widget_result);
    const staleLiveness = buildActionLivenessContract(context, {
      ack_status: "dropped",
      state_advanced: false,
      reason_code: stalePreflight.earlyDropReasonCode || "stale_payload_dropped",
    });
    const enrichedWidgetResult =
      Object.keys(staleWidgetResult).length > 0
        ? attachActionLivenessToResult(staleWidgetResult, staleLiveness)
        : staleWidgetResult;
    const structuredMeta = resolveStructuredContentMetaFromWidgetResult(enrichedWidgetResult, {
      step: context.currentStepId || "step_0",
      specialist: "",
    });
    const enriched = {
      structuredContent: {
        ...toRecord(stalePreflight.earlyResponse.structuredContent),
        meta: structuredMeta,
        result: buildStructuredContentResult(enrichedWidgetResult),
      },
      meta: {
        ...toRecord(stalePreflight.earlyResponse.meta),
        widget_result: enrichedWidgetResult,
      },
    };
    logActionLivenessOutcome({
      context,
      stepId: safeString(staleWidgetResult.current_step_id || context.currentStepId) || "step_0",
      contractId: resolveContractIdFromRecord(staleWidgetResult),
      incomingOrdering,
      liveness: staleLiveness,
      outgoingOrdering: {
        sessionId: safeString((staleWidgetResult.state as Record<string, unknown> | undefined)?.bootstrap_session_id || incomingOrdering.sessionId),
        epoch: parsePositiveInt((staleWidgetResult.state as Record<string, unknown> | undefined)?.bootstrap_epoch || incomingOrdering.epoch),
        responseSeq: parsePositiveInt((staleWidgetResult.state as Record<string, unknown> | undefined)?.response_seq || incomingOrdering.responseSeq),
        hostWidgetSessionId: safeString(
          (staleWidgetResult.state as Record<string, unknown> | undefined)?.host_widget_session_id ||
            incomingOrdering.hostWidgetSessionId ||
            context.hostWidgetSessionId
        ),
      },
    });
    return enriched;
  }

  context.stateForTool = stalePreflight.stateForTool;
  incomingOrdering = stalePreflight.incomingOrdering;
  const staleRebaseApplied = stalePreflight.staleRebaseApplied;
  const staleRebaseReasonCode = stalePreflight.staleRebaseReasonCode;

  try {
    trace?.mark("load_step");
    const runStepTool = await getRunStep();
    trace?.mark("run_step");
    const result = await runStepTool({
      user_message: context.userMessage,
      input_mode: args.input_mode,
      locale_hint: context.localeHint,
      locale_hint_source: context.localeHintSource,
      state: context.stateForTool,
    });
    const { debug: _omit, ...resultForClientRaw } = result as {
      debug?: unknown;
      [key: string]: unknown;
    };
    const resultStateRaw =
      resultForClientRaw && typeof resultForClientRaw.state === "object" && resultForClientRaw.state
        ? (resultForClientRaw.state as Record<string, unknown>)
        : {};
    delete resultStateRaw.__client_action_id;
    const sessionId = safeString(resultStateRaw.bootstrap_session_id || incomingOrdering.sessionId);
    trace?.bind(sessionId);
    trace?.mark("allocate_sequence");
    const responseSeq = await nextBootstrapResponseSeq(sessionId);
    trace?.mark("build_result");
    const epoch = parsePositiveInt(resultStateRaw.bootstrap_epoch || incomingOrdering.epoch);

    let resultForClient = attachBootstrapDiagnostics({
      responseKind: "run_step",
      resultForClient: resultForClientRaw,
      bootstrapSessionId: sessionId,
      bootstrapEpoch: epoch,
      responseSeq,
      hostWidgetSessionId: context.hostWidgetSessionId,
    });
    resultForClient = attachIdempotencyDiagnostics({
      resultForClient,
      idempotencyKey: context.idempotencyKey,
      outcome: "fresh",
    });
    const stateAdvanced = hasStateAdvancedByResponseSeq(incomingOrdering, responseSeq);
    const resultError = toRecord(resultForClient.error);
    const resultErrorType = safeString((resultError.type as string | undefined) ?? "").trim().toLowerCase();
    const resultErrorReason = safeString((resultError.reason as string | undefined) ?? "").trim().toLowerCase();
    const livenessContract = buildActionLivenessContract(context, {
      ack_status: resultForClient.ok === true ? "accepted" : (resultErrorType === "timeout" ? "timeout" : "rejected"),
      state_advanced: resultForClient.ok === true ? stateAdvanced : false,
      reason_code:
        resultForClient.ok === true
          ? (stateAdvanced ? "" : "state_not_advanced")
          : (resultErrorReason || resultErrorType || "explicit_error"),
    });
    resultForClient = attachActionLivenessToResult(resultForClient, livenessContract);

    const stepMeta = safeString((result as { state?: { current_step?: string } }).state?.current_step ?? "unknown") || "unknown";
    const specialistMeta = safeString((result as { active_specialist?: string }).active_specialist ?? "unknown") || "unknown";
    const resultState =
      resultForClient && typeof resultForClient.state === "object" && resultForClient.state
        ? (resultForClient.state as Record<string, unknown>)
        : {};
    const resultUi =
      resultForClient && typeof resultForClient.ui === "object" && resultForClient.ui
        ? (resultForClient.ui as Record<string, unknown>)
        : {};
    const resultUiFlags =
      resultUi.flags && typeof resultUi.flags === "object"
        ? (resultUi.flags as Record<string, unknown>)
        : {};
    const resultUiView =
      resultUi.view && typeof resultUi.view === "object"
        ? (resultUi.view as Record<string, unknown>)
        : {};

    // A replay or a stale drop returns above without allocating a new turn.
    emitUsageAnalyticsEvents(resultForClient, resultState, responseSeq, context);
    const bootstrapWaitingLocale = resultUiFlags.bootstrap_waiting_locale === true;
    const bootstrapRetryHint = safeString(resultUiFlags.bootstrap_retry_hint ?? "");
    const bootstrapRetryScheduled = bootstrapWaitingLocale && bootstrapRetryHint === "poll";

    logStructuredEvent(
      "info",
      "run_step_response",
      {
        correlation_id: context.correlationId,
        trace_id: context.traceId,
        session_id: safeString(resultState.bootstrap_session_id || sessionId),
        step_id: safeString(resultState.current_step ?? stepMeta) || "unknown",
        contract_id: resolveContractIdFromRecord(resultForClient),
      },
      {
        input_mode: context.inputMode || "chat",
        resolved_language: safeString(resultState.language ?? ""),
        language_source: safeString(resultState.language_source ?? ""),
        ui_strings_status: safeString(resultState.ui_strings_status ?? ""),
        ui_translation_mode: safeString(resultState.ui_translation_mode ?? ""),
        ui_strings_critical_ready: safeString(resultState.ui_strings_critical_ready ?? ""),
        ui_strings_full_ready: safeString(resultState.ui_strings_full_ready ?? ""),
        bootstrap_phase: safeString(resultState.bootstrap_phase ?? resultUiFlags.bootstrap_phase ?? ""),
        ui_bootstrap_status: safeString(resultState.ui_bootstrap_status ?? ""),
        ui_gate_status: safeString(resultState.ui_gate_status ?? ""),
        ui_gate_reason: safeString(resultState.ui_gate_reason ?? ""),
        ui_gate_since_ms: Number(resultState.ui_gate_since_ms ?? 0) || 0,
        bootstrap_waiting_locale: bootstrapWaitingLocale,
        bootstrap_retry_scheduled: bootstrapRetryScheduled,
        ui_view_mode: safeString(resultUiView.mode ?? ""),
        server_duration_ms: Date.now() - nowMs,
        response_seq: responseSeq,
        session_ref: sessionId ? sessionRef(sessionId) : undefined,
        ...(process.env.WIDGET_DIAGNOSTICS !== "0" && resultState.current_step === "step_0" ? {
          validation_state: ["step0_editing","step0_ready"].find(v => v === resultUiView.interaction_state) ?? "other",
          validation_final_present: typeof resultState.step_0_final === "string" && resultState.step_0_final.trim() !== "",
          validation_input_present: typeof resultState.normalized_user_input === "string" && resultState.normalized_user_input.trim() !== "",
        } : {}),
        observation_screen: process.env.WIDGET_DIAGNOSTICS === "0" ? "" :
          observationScreen(resultState.current_step, resultUiView.mode) ?? "",
        // Only known machine codes. Never expose the suggestion text or error payload.
        rejection_detail: resultErrorType === "invalid_state"
          ? ["missing_or_mismatched_suggestion_snapshot", "empty_first_suggestion"]
            .find(code => code === toRecord(resultError.details).reason) : undefined,
        ui_action_start_present: safeString(resultState.ui_action_start ?? "") === "ACTION_START",
        host_widget_session_id_present: context.hostWidgetSessionId ? "true" : "false",
        active_specialist: specialistMeta,
        accept_reason_code: staleRebaseApplied ? "accepted_after_stale_rebase" : "accepted_fresh_dispatch",
        rebase_applied: staleRebaseApplied,
        rebase_reason_code: staleRebaseReasonCode,
        ack_status: livenessContract.ack_status,
        state_advanced: livenessContract.state_advanced,
      reason_code: livenessContract.reason_code,
      failure_class: classifyActionLivenessFailureClass(livenessContract),
      action_code_echo: livenessContract.action_code_echo,
      client_action_id_echo: livenessContract.client_action_id_echo,
    }
    );
    logActionLivenessOutcome({
      context,
      stepId: safeString(resultState.current_step || stepMeta) || "unknown",
      contractId: resolveContractIdFromRecord(resultForClient),
      incomingOrdering,
      outgoingOrdering: {
        sessionId: safeString(resultState.bootstrap_session_id || sessionId),
        epoch: parsePositiveInt(resultState.bootstrap_epoch || epoch),
        responseSeq: parsePositiveInt(resultState.response_seq || responseSeq),
        hostWidgetSessionId: safeString(resultState.host_widget_session_id || context.hostWidgetSessionId),
      },
      liveness: livenessContract,
    });

    const structuredContent: Record<string, unknown> = {
      title: `The Business Strategy Canvas Builder (${VERSION})`,
      meta: normalizeStructuredContentMeta({ step: stepMeta, specialist: specialistMeta }),
      result: buildStructuredContentResult(resultForClient),
    };

    trace?.mark("write_snapshot");
    await registerBootstrapSnapshot({
      result: resultForClient,
      nowMs: Date.now(),
    });

    if (idempotencyTracker) {
      trace?.mark("complete_action");
      await markIdempotencyCompleted({
        registryKey: idempotencyTracker.registryKey,
        scopeKey: idempotencyTracker.scopeKey,
        idempotencyKey: idempotencyTracker.idempotencyKey,
        requestHash: idempotencyTracker.requestHash,
        resultForClient,
        nowMs: Date.now(),
      });
    }

    return {
      structuredContent,
      meta: {
        widget_result: resultForClient,
      },
    };
  } catch (error: unknown) {
    trace?.fail("step", error);
    trace?.mark("fallback");
    const err = error as Record<string, unknown>;
    const debugState = context.stateForTool as { debug?: { enable?: unknown } };
    const debugEnabled =
      process.env.LOCAL_DEV === "1" ||
      safeString(debugState.debug?.enable ?? "").toLowerCase() === "true";
    const errorStatus = (err.status ?? (err as { statusCode?: unknown }).statusCode) as unknown;
    const errorCode = err.code as unknown;
    const classification = classifyRunStepExecutionError(err);

    logStructuredEvent(
      "error",
      "run_step_error",
      {
        correlation_id: context.correlationId,
        trace_id: context.traceId,
        session_id: incomingOrdering.sessionId || safeString((context.stateForTool as { bootstrap_session_id?: unknown }).bootstrap_session_id),
        step_id: safeString((context.stateForTool as { current_step?: unknown }).current_step ?? context.currentStepId) || "step_0",
        contract_id: resolveContractIdFromRecord({ state: context.stateForTool }),
      },
      {
        message: safeString((err.message as string | undefined) ?? String(err ?? "unknown_error")),
        status: errorStatus === undefined ? "" : safeString(errorStatus),
        code: errorCode === undefined ? "" : safeString(errorCode),
        error_category: classification.category,
        error_severity: classification.severity,
        error_type: classification.type,
        retry_action: classification.retry_action,
        debug_enabled: debugEnabled ? "true" : "false",
      }
    );

    const stack = err.stack;
    if (debugEnabled && stack) {
      logStructuredEvent(
        "error",
        "run_step_error_stack",
        {
          correlation_id: context.correlationId,
          trace_id: context.traceId,
          session_id: incomingOrdering.sessionId || safeString((context.stateForTool as { bootstrap_session_id?: unknown }).bootstrap_session_id),
          step_id: safeString((context.stateForTool as { current_step?: unknown }).current_step ?? context.currentStepId) || "step_0",
          contract_id: resolveContractIdFromRecord({ state: context.stateForTool }),
        },
        {
          stack: safeString(stack),
          openai_api_key_present: Boolean(process.env.OPENAI_API_KEY),
        }
      );
    }

    const currentState = (() => {
      try {
        return normalizeState(
          context.stateForTool && typeof context.stateForTool === "object"
            ? context.stateForTool
            : getDefaultState()
        );
      } catch {
        return getDefaultState();
      }
    })();
    delete (currentState as Record<string, unknown>).__client_action_id;
    const currentStep = safeString((currentState as { current_step?: unknown }).current_step ?? "step_0") || "step_0";

    const responseSeq = await nextBootstrapResponseSeq(
      incomingOrdering.sessionId || context.normalizedBootstrapSessionId
    );
    const fallbackResultBase = {
      ok: false as const,
      tool: "run_step",
      current_step_id: currentStep,
      active_specialist: "",
      text: "",
      prompt: "",
      specialist: {},
      state: currentState,
      error: {
        type: classification.type,
        category: classification.category,
        severity: classification.severity,
        retryable: classification.severity === "transient",
        code: classification.code,
        message: classification.user_message,
        retry_action: classification.retry_action,
      },
    };

    let fallbackResult = attachBootstrapDiagnostics({
      responseKind: "run_step",
      resultForClient: fallbackResultBase as Record<string, unknown>,
      bootstrapSessionId: incomingOrdering.sessionId,
      bootstrapEpoch: incomingOrdering.epoch,
      responseSeq,
      hostWidgetSessionId: context.hostWidgetSessionId || incomingOrdering.hostWidgetSessionId,
    });
    fallbackResult = attachIdempotencyDiagnostics({
      resultForClient: fallbackResult,
      idempotencyKey: context.idempotencyKey,
      outcome: "fresh",
    });
    const fallbackLiveness = buildActionLivenessContract(context, {
      ack_status: classification.severity === "transient" ? "timeout" : "rejected",
      state_advanced: false,
      reason_code: safeString(classification.type || classification.code || "run_step_error"),
    });
    fallbackResult = attachActionLivenessToResult(fallbackResult, fallbackLiveness);
    enforceRunStepViewContractGuard(fallbackResult as never);
    logActionLivenessOutcome({
      context,
      stepId: currentStep,
      contractId: resolveContractIdFromRecord(fallbackResult),
      incomingOrdering,
      outgoingOrdering: {
        sessionId: safeString((fallbackResult.state as Record<string, unknown> | undefined)?.bootstrap_session_id || incomingOrdering.sessionId),
        epoch: parsePositiveInt((fallbackResult.state as Record<string, unknown> | undefined)?.bootstrap_epoch || incomingOrdering.epoch),
        responseSeq: parsePositiveInt((fallbackResult.state as Record<string, unknown> | undefined)?.response_seq || responseSeq),
        hostWidgetSessionId: safeString(
          (fallbackResult.state as Record<string, unknown> | undefined)?.host_widget_session_id ||
            incomingOrdering.hostWidgetSessionId ||
            context.hostWidgetSessionId
        ),
      },
      liveness: fallbackLiveness,
    });

    trace?.mark("write_snapshot");
    await registerBootstrapSnapshot({
      result: fallbackResult,
      nowMs: Date.now(),
    });

    if (idempotencyTracker) {
      trace?.mark("complete_action");
      await markIdempotencyCompleted({
        registryKey: idempotencyTracker.registryKey,
        scopeKey: idempotencyTracker.scopeKey,
        idempotencyKey: idempotencyTracker.idempotencyKey,
        requestHash: idempotencyTracker.requestHash,
        resultForClient: fallbackResult,
        nowMs: Date.now(),
      });
    }

    const structuredContent: Record<string, unknown> = {
      title: `The Business Strategy Canvas Builder (${VERSION})`,
      meta: resolveStructuredContentMetaFromWidgetResult(fallbackResult as Record<string, unknown>, {
        step: currentStep,
        specialist: "error",
      }),
      result: buildStructuredContentResult(fallbackResult as Record<string, unknown>),
    };
    return {
      structuredContent,
      meta: {
        widget_result: fallbackResult,
      },
    };
  }
}

export {
  buildStructuredContentResult as __buildStructuredContentResultForTests,
  loadUiHtml,
  runStepHandler,
};
