import type { RunStepError, RunStepSuccess } from "./run_step_runtime_types.js";
import {
  dropIncompatibleLastSpecialistResult,
  resolveStateLocaleAuthority,
} from "./locale_continuity.js";
import { resolveUiStringForState } from "../i18n/ui_strings_lookup.js";
import {
  logStepFinalConfirmationEvents,
  snapshotStateForFinalConfirmation,
} from "./run_step_final_confirmation_logging.js";

function sanitizeDreamPendingScores(raw: unknown): string[][] {
  if (!Array.isArray(raw)) return [];
  return raw.map((row) =>
    Array.isArray(row)
      ? row.map((value) => {
          const numeric = Number(value);
          if (!Number.isFinite(numeric) || numeric < 1 || numeric > 10) return "";
          return String(Math.round(numeric));
        })
      : []
  );
}

export async function runStepRuntimeExecute(
  rawArgs: unknown,
  deps: any
): Promise<RunStepSuccess | RunStepError> {
  const {
    parseRunStepIngressArgs, STEP_0_ID, ACTIONCODE_REGISTRY, normalizeLocaleHint,
    resolveHolisticPolicyFlags,
    normalizeStateLanguageSource, logStructuredEvent, createStructuredLogContextFromState,
    deriveTransitionEventFromLegacy, orchestrateFromTransition, envFlagEnabled, createTurnLlmAccumulator,
    registerTurnLlmCall, normalizeUsage, runStepPreflightHelpers, applyRunStepServerTransients, createRunStepRuntimeFinalizeLayer,
    resolveModelForCall, shouldLogLocalDevDiagnostics, isUiTranslationFastModelV1Enabled,
    isUiI18nV3LangBootstrapEnabled, isUiStartTriggerLangResolveV1Enabled, isInteractiveLocaleReady,
    normalizeLangCode, ensureUiStringsForState, resolveLanguageForTurn,
    labelKeysForActionCodes, bumpUiI18nCounter, turnUsageFromAccumulator, getDreamRuntimeMode,
    DREAM_STEP_ID, DREAM_EXPLAINER_SPECIALIST, buildTextForWidget, deriveSuggestionStateForWidget, pickPrompt, renderFreeTextTurnPolicy,
    validateRenderedContractOrRecover, applyUiPhaseByStep, runStepRuntimePreflightLayer, STEP_0_SPECIALIST,
    isUiLocaleReadyGateV1Enabled, hasUsableSpecialistForRetry, buildTransientFallbackSpecialist,
    deriveBootstrapContract, buildFailClosedState,
    normalizeLanguageSource, isUiStep0LangResetGuardV1Enabled, runStepRuntimeActionRoutingLayer,
    PURPOSE_STEP_ID, BIGWHY_STEP_ID, ROLE_STEP_ID, ENTITY_STEP_ID, STRATEGY_STEP_ID, TARGETGROUP_STEP_ID,
    PRODUCTSSERVICES_STEP_ID, RULESOFTHEGAME_STEP_ID, PRESENTATION_STEP_ID,
    ACTION_PRETRANSITION_BY_ACTIONCODE, DREAM_START_EXERCISE_ACTION_CODES, resolveActionCodeTransition,
    setUiRenderModeByStep, buildContractId, processActionCode, firstConfirmActionCodeForStep, firstGuidanceActionCodeForStep, shouldPretransitionActionCode, setDreamRuntimeMode, provisionalValueForStep,
    clearProvisionalValue, clearStepInteractiveState, isUiStateHygieneSwitchV1Enabled,
    isCompareEligibleContext, buildCompareFromPendingSpecialist,
    applyComparePickSelection, isComparePickRouteToken, isRefineAdjustRouteToken, buildCompareFromTurn,
    pickCompareAgentBase, copyPendingCompareState, normalizeNonStep0OfftopicSpecialist,
    uiStringFromStateMap, uiDefaultString, attachRegistryPayload, langFromState, UI_CONTRACT_VERSION,
    DREAM_FORCE_REFINE_ROUTE_PREFIX, DREAM_EXPLAINER_OVERLAP_REPAIR_ROUTE_PREFIX, DREAM_EXPLAINER_MULTI_REWRITE_REPAIR_ROUTE_PREFIX, DREAM_EXPLAINER_CLUSTER_THEME_REPAIR_ROUTE_PREFIX, STRATEGY_CONSOLIDATE_ROUTE_TOKEN, DREAM_SPECIALIST, PURPOSE_SPECIALIST, BIGWHY_SPECIALIST, ENTITY_SPECIALIST, STRATEGY_SPECIALIST,
    callSpecialistStrictSafe, normalizeLocalizedConceptTerms, normalizeEntitySpecialistResult, applyCentralMetaTopicRouter,
    normalizeStep0AskDisplayContract, hasValidStep0Final, applyPostSpecialistStateMutations,
    isMetaOfftopicFallbackTurn, hasDreamSpecialistCandidate,
    buildDreamRefineFallbackSpecialist, strategyStatementsForConsolidateGuard, enforceDreamBuilderQuestionProgress,
    applyMotivationQuotesContractV11, compareSelectionMessage, applyStateUpdate, parseStep0Final,
    inferStep0SeedFromInitialMessage, step0ReadinessQuestion, step0CardDescForState, step0QuestionForState, generatePresentationAssets,
    classifyAcceptedOutputUserTurn, classifyBusinessListTurn, classifyUserTurnSemantics,
    runStepRuntimeSpecialRoutesLayer, runStepRuntimePostPipelineLayer,
    looksLikeMetaInstruction, ROLE_SPECIALIST, PRESENTATION_SPECIALIST, DREAM_PICK_ONE_ROUTE_TOKEN,
    PURPOSE_CHOOSE_FOR_ME_ROUTE_TOKEN, BIGWHY_CHOOSE_FOR_ME_ROUTE_TOKEN, ROLE_CHOOSE_FOR_ME_ROUTE_TOKEN, ENTITY_CHOOSE_FOR_ME_ROUTE_TOKEN,
    STRATEGY_CHOOSE_FOR_ME_ROUTE_TOKEN,
    PRESENTATION_MAKE_ROUTE_TOKEN, SWITCH_TO_SELF_DREAM_TOKEN,
    DREAM_START_EXERCISE_ROUTE_TOKEN,
    prepareUserInputSurface, parseExplicitLanguageOverride,
  } = deps;
  const ingressParsed = parseRunStepIngressArgs(rawArgs, { defaultStepId: STEP_0_ID });
  const incomingLanguageSourceRaw = ingressParsed.incomingLanguageSourceRaw;
  if (!ingressParsed.ok) {
    return {
      ok: false,
      tool: "run_step",
      current_step_id: ingressParsed.currentStep,
      active_specialist: String((ingressParsed.blockedState as Record<string, unknown>).active_specialist || ""),
      text: "",
      prompt: "",
      specialist: {},
      registry_version: ACTIONCODE_REGISTRY.version,
      state: ingressParsed.blockedState,
      error: {
        type: "invalid_state",
        category: "contract",
        severity: "fatal",
        retryable: false,
        message: resolveUiStringForState(
          ingressParsed.blockedState as Record<string, unknown>,
          "runtime.error.ingress_invalid"
        ),
        retry_action: "restart_session",
        required_action: "restart_session",
        details: ingressParsed.issues,
      },
    };
  }
  const args = ingressParsed.args;
  const inputMode = args.input_mode || "chat";
  const localeHint = normalizeLocaleHint(String(args.locale_hint ?? ""));
  const localeHintSourceRaw = String(args.locale_hint_source ?? "none").trim();
  const localeHintSource =
  localeHintSourceRaw === "openai_locale" ||
  localeHintSourceRaw === "webplus_i18n" ||
  localeHintSourceRaw === "request_header" ||
  localeHintSourceRaw === "message_detect"
    ? localeHintSourceRaw
    : "none";
  // Runtime contract marker: BSC_WORDING_CHOICE_V2 remains the single-path runtime flag.
  const policyFlags = resolveHolisticPolicyFlags();
  const compareEnabled = policyFlags.compareV2;
  const compareIntentV1 = compareEnabled && policyFlags.compareIntentV1;
  const motivationQuotesEnabled = policyFlags.motivationQuotesV11;
  if (process.env.ACTIONCODE_LOG_INPUT_MODE === "1") {
    const incomingLanguageSourceNormalized = normalizeStateLanguageSource((args.state as Record<string, unknown>)?.language_source);
    const loggingState =
      args.state && typeof args.state === "object" ? (args.state as Record<string, unknown>) : {};
    logStructuredEvent("info", "run_step_input_mode", createStructuredLogContextFromState(loggingState, {
      step_id: args.current_step_id || loggingState.current_step,
    }), {
      inputMode,
      locale_hint: localeHint,
      locale_hint_source: localeHintSource,
      incoming_language_source_raw: incomingLanguageSourceRaw,
      incoming_language_source_normalized: incomingLanguageSourceNormalized,
    });
  }
  const decideOrchestration = (routeState: any, routeUserMessage: string) => {
    const event = deriveTransitionEventFromLegacy({ state: routeState, userMessage: routeUserMessage });
    return orchestrateFromTransition({
      state: routeState,
      userMessage: routeUserMessage,
      event,
    });
  };

  const baselineModel = process.env.OPENAI_MODEL?.trim() || "gpt-6-luna";
  const model = baselineModel;
  const modelRoutingEnabled = envFlagEnabled("BSC_MODEL_ROUTING_V1", false);
  const modelRoutingShadow = envFlagEnabled("BSC_MODEL_ROUTING_SHADOW", true);
  const tokenLoggingEnabled = envFlagEnabled("BSC_TOKEN_LOGGING_V1", process.env.LOCAL_DEV === "1");
  const llmTurnAccumulator = createTurnLlmAccumulator();
  const uiI18nTelemetry = {
    legacy_i18n_migration_count: 0,
    ui_strings_missing_keys: 0,
    translation_fallbacks: 0,
    translation_missing_keys: 0,
    translation_html_violations: 0,
    locale_hint_used_count: 0,
    locale_hint_missing_count: 0,
    language_source_overridden_count: 0,
    ui_strings_pending_count: 0,
    parity_errors: 0,
    parity_recovered: 0,
    confirm_gate_blocked_count: 0,
    step0_escape_ready_recovered_count: 0,
    compare_body_sanitized_count: 0,
    semantic_prompt_missing_count: 0,
    semantic_confirm_blocked_count: 0,
    state_hygiene_resets_count: 0,
    compare_feedback_fallback_count: 0,
  };
  let migrationApplied = false;
  let migrationFromVersion = "";
  let blockingMarkerClass = "none";

  const rememberLlmCall = (value: { attempts: number; usage: any; model: string }) => {
    registerTurnLlmCall(llmTurnAccumulator, {
      attempts: value.attempts,
      usage: normalizeUsage(value.usage),
      model: value.model,
    });
  };

  const preflight = runStepPreflightHelpers.initializeRunStepPreflight({
    args,
    localeHint,
    localeHintSource,
    inputMode,
    uiI18nTelemetry,
  });
  let state = applyRunStepServerTransients(preflight.state, preflight.serverState);
  if (preflight.unsupportedStateVersion) {
    const blockedState = buildFailClosedState(state, "session_upgrade_required", {
      requestedLang: localeHint,
    });
    return {
      ok: false,
      tool: "run_step",
      current_step_id: String(blockedState.current_step || STEP_0_ID),
      active_specialist: String((blockedState as Record<string, unknown>).active_specialist || ""),
      text: "",
      prompt: "",
      specialist: {},
      registry_version: ACTIONCODE_REGISTRY.version,
      state: blockedState,
      error: {
        type: "session_upgrade_required",
        category: "contract",
        severity: "fatal",
        retryable: false,
        message: resolveUiStringForState(
          blockedState as Record<string, unknown>,
          "runtime.error.session_state_newer"
        ),
        retry_action: "restart_session",
        required_action: "restart_session",
      },
    };
  }
  migrationApplied = preflight.migrationApplied;
  migrationFromVersion = preflight.migrationFromVersion;
  const transientTextSubmit = preflight.transientTextSubmit;
  const transientPendingScores = preflight.transientPendingScores;
  const isBootstrapPollCall = preflight.isBootstrapPollCall;
  const pristineAtEntry = preflight.pristineAtEntry;
  const rawNormalized = preflight.rawNormalized;
  const lastSpecialistResult =
    (preflight.lastSpecialistResult as Record<string, unknown> | null | undefined) || {};
  let actionCodeRaw = preflight.actionCodeRaw;
  let userMessage = preflight.userMessage;
  let submittedUserText = preflight.submittedUserText;
  let clickedLabelForNoRepeat = preflight.clickedLabelForNoRepeat;
  let clickedActionCodeForNoRepeat = preflight.clickedActionCodeForNoRepeat;
  let languageResolvedThisTurn = false;
  const finalizeLayer = createRunStepRuntimeFinalizeLayer({
    routing: {
      baselineModel,
      modelRoutingEnabled,
      modelRoutingShadow,
      getState: () => state,
      getActionCodeRaw: () => actionCodeRaw,
      deriveIntentTypeForRouting: runStepPreflightHelpers.deriveIntentTypeForRouting,
      resolveModelForCall,
      shouldLogLocalDevDiagnostics,
      isUiTranslationFastModelV1Enabled,
    },
    i18n: {
      localeHint,
      localeHintSource,
      inputMode: inputMode === "widget" ? "widget" : "chat",
      isBootstrapPollCall,
      uiI18nTelemetry,
      isUiI18nV3LangBootstrapEnabled,
      isUiStartTriggerLangResolveV1Enabled,
      isInteractiveLocaleReady,
      normalizeLangCode,
      ensureUiStringsForState,
      resolveLanguageForTurn,
      isLanguageResolvedThisTurn: () => languageResolvedThisTurn,
    },
    response: {
      tokenLoggingEnabled,
      baselineModel,
      labelKeysForActionCodes,
      onUiParityError: () => bumpUiI18nCounter(uiI18nTelemetry, "parity_errors"),
      attachRegistryPayload: (payload: any, specialist: any, flagsOverride: any, actionCodesOverride: any, renderedActionsOverride: any, compareOverride: any, contractMetaOverride: any) =>
        attachRegistryPayload(
          payload,
          specialist,
          flagsOverride,
          actionCodesOverride,
          renderedActionsOverride,
          compareOverride,
          contractMetaOverride
        ) as RunStepSuccess | RunStepError,
      uiI18nTelemetry,
      getMigrationApplied: () => migrationApplied,
      getMigrationFromVersion: () => migrationFromVersion,
      getBlockingMarkerClass: () => blockingMarkerClass,
      resolveTurnTokenUsage: () => ({
        usage: turnUsageFromAccumulator(llmTurnAccumulator),
        attempts: llmTurnAccumulator.attempts,
        models: [...llmTurnAccumulator.models.values()],
      }),
      getDreamRuntimeMode,
      getDreamStepId: () => DREAM_STEP_ID,
      getDreamExplainerSpecialist: () => DREAM_EXPLAINER_SPECIALIST,
      buildTextForWidget,
      deriveSuggestionStateForWidget,
      pickPrompt,
      renderFreeTextTurnPolicy,
      validateRenderedContractOrRecover,
      applyUiPhaseByStep,
    },
  });

  const preflightLayer = await runStepRuntimePreflightLayer({
    ports: runStepPreflightHelpers,
    runtime: {
      state,
      isBootstrapPollCall,
      actionCodeRaw,
      userMessage,
      submittedUserText,
      clickedLabelForNoRepeat,
      clickedActionCodeForNoRepeat,
      transientTextSubmit,
    },
    constants: {
      step0Id: STEP_0_ID,
      step0Specialist: STEP_0_SPECIALIST,
      localeHint,
      localeHintSource,
      inputMode: inputMode === "widget" ? "widget" : "chat",
    },
    finalize: {
      isUiLocaleReadyGateV1Enabled,
      resolveLocaleAndUiStringsReady: finalizeLayer.resolveLocaleAndUiStringsReady,
      ensureUiStrings: finalizeLayer.ensureUiStrings,
      finalizeResponse: finalizeLayer.finalizeResponse,
      attachRegistryPayload: (payload: any, specialist: any, flagsOverride: any) =>
        finalizeLayer.attachRegistryPayload(payload, specialist, flagsOverride),
    },
    behavior: {
      hasUsableSpecialistForRetry,
      buildTransientFallbackSpecialist,
      deriveBootstrapContract,
      buildTextForWidget,
      pickPrompt,
      buildFailClosedState,
    },
    language: {
      normalizeLangCode,
      normalizeLanguageSource,
      isUiStep0LangResetGuardV1Enabled,
    },
  });
  if (preflightLayer.response) {
    return preflightLayer.response as RunStepSuccess | RunStepError;
  }

  state = preflightLayer.state;
  actionCodeRaw = preflightLayer.actionCodeRaw;
  userMessage = preflightLayer.userMessage;
  submittedUserText = preflightLayer.submittedUserText;
  clickedLabelForNoRepeat = preflightLayer.clickedLabelForNoRepeat;
  clickedActionCodeForNoRepeat = preflightLayer.clickedActionCodeForNoRepeat;
  blockingMarkerClass = preflightLayer.blockingMarkerClass;
  (state as Record<string, unknown>).__turn_last_routing_action_code = String(actionCodeRaw || "");
  (state as Record<string, unknown>).__turn_last_routing_intent_type = "";
  (state as Record<string, unknown>).__llm_call_meta = [];
  (state as Record<string, unknown>).__llm_call_seq = 0;
  (state as Record<string, unknown>).__last_llm_routing_source = "";
  (state as Record<string, unknown>).__last_llm_candidate_model = "";
  (state as Record<string, unknown>).__last_llm_selected_model = "";
  (state as Record<string, unknown>).__last_llm_elapsed_ms = "";
  (state as Record<string, unknown>).__last_llm_model_source = "";
  (state as Record<string, unknown>).__last_llm_action_code = "";
  (state as Record<string, unknown>).__last_llm_intent_type = "";

  const surfaceCorrection = await prepareUserInputSurface(
    {
      model,
      state,
      userMessage,
      submittedUserText,
      actionCodeRaw,
      localeHint,
      normalizeLangCode,
    },
    parseExplicitLanguageOverride
  );
  if (surfaceCorrection?.llmCall) {
    rememberLlmCall(surfaceCorrection.llmCall);
  }
  const correctedInput = String(surfaceCorrection?.correctedText || "").trim();
  const isInteractiveTextInput = Boolean(
    correctedInput &&
      !correctedInput.startsWith("ACTION_") &&
      !correctedInput.startsWith("__ROUTE__") &&
      !correctedInput.startsWith("choice:")
  );
  if (isInteractiveTextInput) {
    userMessage = correctedInput;
    if (String(submittedUserText || "").trim()) {
      submittedUserText = correctedInput;
    }
  }
  (state as Record<string, unknown>).normalized_user_input = isInteractiveTextInput ? correctedInput : "";
  (state as Record<string, unknown>).normalized_user_input_source = isInteractiveTextInput
    ? String(surfaceCorrection?.source || "passthrough")
    : "";

  const localeAuthorityBeforeResolve = resolveStateLocaleAuthority(state);
  state = await finalizeLayer.ensureLanguage(state, userMessage);
  state = dropIncompatibleLastSpecialistResult(state, {
    previousAuthority: localeAuthorityBeforeResolve,
  });
  const stateRef = state as Record<string, unknown>;
  const dreamRuntimeModeAfterLanguage = String(getDreamRuntimeMode(state) || "").trim();
  const currentStepAfterLanguage = String(stateRef.current_step || "").trim();
  const persistedLastSpecialist =
    stateRef.last_specialist_result && typeof stateRef.last_specialist_result === "object"
      ? (stateRef.last_specialist_result as Record<string, unknown>)
      : {};
  const scoringPhaseAfterLanguage =
    String(persistedLastSpecialist.scoring_phase || "").trim().toLowerCase() === "true";
  const isDreamBuilderScoringTurn =
    currentStepAfterLanguage === DREAM_STEP_ID &&
    (dreamRuntimeModeAfterLanguage === "builder_scoring" || scoringPhaseAfterLanguage);
  if (isDreamBuilderScoringTurn) {
    const canonicalDreamStatements = Array.isArray(stateRef.dream_builder_statements)
      ? (stateRef.dream_builder_statements as unknown[])
          .map((value) => String(value || "").trim())
          .filter(Boolean)
      : [];
    if (canonicalDreamStatements.length > 0) {
      stateRef.dream_scoring_statements = canonicalDreamStatements;
    }
    if (Array.isArray(persistedLastSpecialist.clusters) && persistedLastSpecialist.clusters.length > 0) {
      stateRef.dream_scoring_clusters = persistedLastSpecialist.clusters;
    }
    if (transientPendingScores) {
      const sanitizedScores = sanitizeDreamPendingScores(transientPendingScores);
      if (sanitizedScores.length > 0) {
        stateRef.dream_scores = sanitizedScores;
      }
    }
  }
  languageResolvedThisTurn = true;
  const actionRoutingConfirmationBaseline = snapshotStateForFinalConfirmation(state);

  const actionRoutingLayer = await runStepRuntimeActionRoutingLayer({
    runtime: {
      state,
      userMessage,
      actionCodeRaw,
      lastSpecialistResult,
      model,
      inputMode: inputMode === "widget" ? "widget" : "chat",
      compareEnabled,
      compareIntentV1,
      uiI18nTelemetry,
    },
    ids: {
      step0Id: STEP_0_ID,
      dreamStepId: DREAM_STEP_ID,
      dreamSpecialist: DREAM_SPECIALIST,
      purposeStepId: PURPOSE_STEP_ID,
      purposeSpecialist: PURPOSE_SPECIALIST,
      bigwhyStepId: BIGWHY_STEP_ID,
      roleStepId: ROLE_STEP_ID,
      entityStepId: ENTITY_STEP_ID,
      strategyStepId: STRATEGY_STEP_ID,
      targetgroupStepId: TARGETGROUP_STEP_ID,
      productsservicesStepId: PRODUCTSSERVICES_STEP_ID,
      rulesofthegameStepId: RULESOFTHEGAME_STEP_ID,
      presentationStepId: PRESENTATION_STEP_ID,
      dreamExplainerSwitchSelfMenuId: "",
    },
    action: {
      pretransitionByActionCode: ACTION_PRETRANSITION_BY_ACTIONCODE as unknown as Record<string, unknown>,
      dreamStartExerciseActionCodes: DREAM_START_EXERCISE_ACTION_CODES,
      resolveActionCodeTransition,
      setUiRenderModeByStep,
      applyUiPhaseByStep,
      buildContractId,
      processActionCode,
      firstConfirmActionCodeForStep,
      firstGuidanceActionCodeForStep,
      shouldPretransitionActionCode,
      setDreamRuntimeMode,
      getDreamRuntimeMode,
    },
    state: {
      provisionalValueForStep,
      clearProvisionalValue,
      clearStepInteractiveState,
      applyPostSpecialistStateMutations,
      isUiStateHygieneSwitchV1Enabled,
      classifyUserTurnSemantics,
      classifyAcceptedOutputUserTurn,
      bumpUiI18nCounter: (telemetry: any, key: any) =>
        bumpUiI18nCounter(
          telemetry as any,
          key as any
        ),
    },
    compare: {
      isCompareEligibleContext,
      buildCompareFromPendingSpecialist,
      applyComparePickSelection,
      isComparePickRouteToken,
      isRefineAdjustRouteToken,
      buildCompareFromTurn,
      pickCompareAgentBase,
      copyPendingCompareState,
    },
    behavior: {
      ensureUiStrings: finalizeLayer.ensureUiStrings,
      normalizeNonStep0OfftopicSpecialist,
      buildTextForWidget,
      pickPrompt,
      uiStringFromStateMap,
      uiDefaultString,
      applyCentralMetaTopicRouter,
      finalizeResponse: finalizeLayer.finalizeResponse,
      attachRegistryPayload: finalizeLayer.attachRegistryPayload,
      resolveResponseUiFlags: (routeToken: any) => ACTIONCODE_REGISTRY.ui_flags[routeToken] || null,
      turnResponseEngine: finalizeLayer.turnResponseEngine,
    },
  });
  if (actionRoutingLayer.response) {
    logStepFinalConfirmationEvents({
      previousState: actionRoutingConfirmationBaseline,
      nextState: actionRoutingLayer.state,
      step0Id: STEP_0_ID,
      parseStep0Final,
    });
    return actionRoutingLayer.response as RunStepSuccess | RunStepError;
  }

  state = actionRoutingLayer.state;
  userMessage = actionRoutingLayer.userMessage;
  const submittedTextIntent = actionRoutingLayer.submittedTextIntent;
  const submittedTextAnchor = actionRoutingLayer.submittedTextAnchor;
  const responseUiFlags = actionRoutingLayer.responseUiFlags;
  state = await finalizeLayer.ensureUiStrings(state, userMessage);
  const lang = langFromState(state);
  const uiI18nCounterPort = (telemetry: unknown, key: string) =>
    bumpUiI18nCounter(
      telemetry as any,
      key as any
    );
  const pipelinePorts = {
    ids: { step0Id: STEP_0_ID, dreamStepId: DREAM_STEP_ID, bigwhyStepId: BIGWHY_STEP_ID, strategyStepId: STRATEGY_STEP_ID, dreamSpecialist: DREAM_SPECIALIST, dreamExplainerSpecialist: DREAM_EXPLAINER_SPECIALIST, strategySpecialist: STRATEGY_SPECIALIST, dreamExplainerSwitchSelfMenuId: "" },
    policy: {
      dreamForceRefineRoutePrefix: DREAM_FORCE_REFINE_ROUTE_PREFIX,
      dreamExplainerOverlapRepairRoutePrefix: DREAM_EXPLAINER_OVERLAP_REPAIR_ROUTE_PREFIX,
      dreamExplainerMultiRewriteRepairRoutePrefix: DREAM_EXPLAINER_MULTI_REWRITE_REPAIR_ROUTE_PREFIX,
      dreamExplainerClusterThemeRepairRoutePrefix: DREAM_EXPLAINER_CLUSTER_THEME_REPAIR_ROUTE_PREFIX,
      strategyConsolidateRouteToken: STRATEGY_CONSOLIDATE_ROUTE_TOKEN,
      bigwhyMaxWords: actionRoutingLayer.bigwhyMaxWords,
      uiContractVersion: UI_CONTRACT_VERSION,
    },
    specialist: { buildRoutingContext: finalizeLayer.buildRoutingContext, callSpecialistStrictSafe },
    normalization: { normalizeLocalizedConceptTerms, normalizeEntitySpecialistResult, applyCentralMetaTopicRouter, normalizeNonStep0OfftopicSpecialist, normalizeStep0AskDisplayContract, hasValidStep0Final },
    state: { applyPostSpecialistStateMutations, getDreamRuntimeMode, isMetaOfftopicFallbackTurn, hasDreamSpecialistCandidate, buildDreamRefineFallbackSpecialist, strategyStatementsForConsolidateGuard, pickBigWhyCandidate: actionRoutingLayer.pickBigWhyCandidate, countWords: actionRoutingLayer.countWords, buildBigWhyTooLongFeedback: actionRoutingLayer.buildBigWhyTooLongFeedback, enforceDreamBuilderQuestionProgress, applyMotivationQuotesContractV11 },
    render: { renderFreeTextTurnPolicy, validateRenderedContractOrRecover, applyUiPhaseByStep, buildContractId },
    compare: {
      classifyBusinessListTurn,
      classifyUserTurnSemantics,
      classifyAcceptedOutputUserTurn,
      isCompareEligibleContext,
      buildCompareFromTurn,
      buildCompareFromPendingSpecialist,
    },
    response: {
      attachRegistryPayload: finalizeLayer.attachRegistryPayload,
      turnResponseEngine: finalizeLayer.turnResponseEngine,
    },
    guard: { looksLikeMetaInstruction },
    i18n: { bumpUiI18nCounter: uiI18nCounterPort },
  };

  const routePorts = {
    ids: { step0Id: STEP_0_ID, step0Specialist: STEP_0_SPECIALIST, dreamStepId: DREAM_STEP_ID, dreamSpecialist: DREAM_SPECIALIST, dreamExplainerSpecialist: DREAM_EXPLAINER_SPECIALIST, purposeStepId: PURPOSE_STEP_ID, purposeSpecialist: PURPOSE_SPECIALIST, roleStepId: ROLE_STEP_ID, roleSpecialist: ROLE_SPECIALIST, strategyStepId: STRATEGY_STEP_ID, strategySpecialist: STRATEGY_SPECIALIST, presentationStepId: PRESENTATION_STEP_ID, presentationSpecialist: PRESENTATION_SPECIALIST, bigwhySpecialist: BIGWHY_SPECIALIST, entitySpecialist: ENTITY_SPECIALIST },
    tokens: { dreamPickOneRouteToken: DREAM_PICK_ONE_ROUTE_TOKEN, purposeChooseForMeRouteToken: PURPOSE_CHOOSE_FOR_ME_ROUTE_TOKEN, bigWhyChooseForMeRouteToken: BIGWHY_CHOOSE_FOR_ME_ROUTE_TOKEN, roleChooseForMeRouteToken: ROLE_CHOOSE_FOR_ME_ROUTE_TOKEN, entityChooseForMeRouteToken: ENTITY_CHOOSE_FOR_ME_ROUTE_TOKEN, strategyChooseForMeRouteToken: STRATEGY_CHOOSE_FOR_ME_ROUTE_TOKEN, presentationMakeRouteToken: PRESENTATION_MAKE_ROUTE_TOKEN, switchToSelfDreamToken: SWITCH_TO_SELF_DREAM_TOKEN, dreamStartExerciseRouteToken: DREAM_START_EXERCISE_ROUTE_TOKEN },
    compare: { compareSelectionMessage, pickPrompt, buildTextForWidget },
    state: {
      applyStateUpdate,
      applyPostSpecialistStateMutations,
      setDreamRuntimeMode,
      getDreamRuntimeMode,
      isUiStateHygieneSwitchV1Enabled,
      clearStepInteractiveState,
    },
    contracts: { renderFreeTextTurnPolicy, validateRenderedContractOrRecover, applyUiPhaseByStep, ensureUiStrings: finalizeLayer.ensureUiStrings, buildContractId },
    step0: { ensureStartState: finalizeLayer.ensureStartState, parseStep0Final, hasValidStep0Final, inferStep0SeedFromInitialMessage, step0ReadinessQuestion, step0CardDescForState, step0QuestionForState },
    presentation: { generatePresentationAssets, uiStringFromStateMap, uiDefaultString },
    specialist: { callSpecialistStrictSafe, buildRoutingContext: finalizeLayer.buildRoutingContext, rememberLlmCall },
    response: { attachRegistryPayload: finalizeLayer.attachRegistryPayload, finalizeResponse: finalizeLayer.finalizeResponse, turnResponseEngine: finalizeLayer.turnResponseEngine },
    i18n: { bumpUiI18nCounter: uiI18nCounterPort },
  };

  const specialRoutesLayer = await runStepRuntimeSpecialRoutesLayer({
    runtime: {
      state,
      confirmationBaselineState: actionRoutingConfirmationBaseline,
      userMessage,
      actionCodeRaw,
      responseUiFlags,
      inputMode: inputMode === "widget" ? "widget" : "chat",
      compareEnabled,
      languageResolvedThisTurn,
      isBootstrapPollCall,
      motivationQuotesEnabled,
      uiI18nTelemetry,
      transientPendingScores: transientPendingScores as number[][] | null,
      submittedUserText,
      submittedTextIntent,
      submittedTextAnchor,
      rawNormalized,
      pristineAtEntry,
      lang,
      model,
    },
    specialist: { decideOrchestration, rememberLlmCall },
    routePorts,
  });
  if (specialRoutesLayer.response) {
    return specialRoutesLayer.response as RunStepSuccess | RunStepError;
  }

  const postPipelineResult = await runStepRuntimePostPipelineLayer({
    context: specialRoutesLayer.context,
    pipelinePorts,
  });
  return postPipelineResult;
}
