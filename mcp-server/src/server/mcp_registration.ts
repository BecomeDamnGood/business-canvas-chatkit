import { McpServer, ResourceTemplate, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";

import {
  MCP_TOOL_CONTRACT_FAMILY_VERSION,
  RUN_STEP_TOOL_CONTRACT_META,
  RUN_STEP_TOOL_INPUT_SCHEMA_VERSION,
  RUN_STEP_TOOL_OUTPUT_SCHEMA_VERSION,
  RunStepToolInputSchema,
  RunStepToolStructuredContentOutputSchema,
} from "../contracts/mcp_tool_contract.js";
import { safeString } from "../server_safe_string.js";

import {
  isFirstStartStep,
  mergeLocaleHintInputs,
  normalizeHostWidgetSessionId,
  normalizeStepId,
  resolveHostWidgetSessionIdFromExtra,
  resolveLocaleHintFromExtra,
} from "./locale_resolution.js";
import {
  readBootstrapOrdering,
} from "./ordering_parity.js";
import {
  logStructuredEvent,
  resolveContractIdFromRecord,
  resolveCorrelationIdFromExtra,
  resolveIdempotencyKeyFromExtra,
  resolveTraceIdFromExtra,
} from "./observability.js";
import {
  UI_RESOURCE_NAME,
  UI_RESOURCE_PATH,
  VERSION,
  normalizeIdempotencyKey,
} from "./server_config.js";
import { buildContentFromResult } from "./run_step_model_result.js";
import type { RequestTrace } from "./request_trace.js";
import { loadUiHtml, runStepHandler } from "./run_step_transport.js";

export const RUN_STEP_TOOL_ANNOTATIONS = Object.freeze({
  readOnlyHint: false,
  openWorldHint: true,
  destructiveHint: false,
  idempotentHint: false,
});

export const RUN_STEP_TOOL_SECURITY_SCHEMES = Object.freeze([{ type: "noauth" }] as const);

// ChatGPT may still use the published tool definition after a server deploy.
// Keep this address stable and put the build version in the HTML itself.
const uiResourceUri = "ui://widget/business-canvas-step-card.html";
const versionedResourceTemplate = "ui://widget/business-canvas-step-card-v{release}.html";

function buildLegacyUiResourceBaseUri(baseUrl: string): string {
  const raw = safeString(baseUrl || "").trim();
  if (!raw) return "";
  try {
    return new URL(UI_RESOURCE_PATH, raw).toString();
  } catch {
    return "";
  }
}

function buildLegacyUiResourceTemplates(baseUri: string): ResourceTemplate[] {
  if (!baseUri) return [];
  return [
    new ResourceTemplate(`${baseUri}{?v}`, { list: undefined }),
    new ResourceTemplate(`${baseUri}{?view}`, { list: undefined }),
    new ResourceTemplate(`${baseUri}{?v,view}`, { list: undefined }),
    new ResourceTemplate(`${baseUri}{?view,v}`, { list: undefined }),
  ];
}

function buildUiResourceContents(params: {
  resourceUri: string;
  baseUrl: string;
  widgetOrigin: string;
  widgetUiCsp: {
    connectDomains: string[];
    resourceDomains: string[];
  };
  widgetCompatCsp: {
    connect_domains: string[];
    resource_domains: string[];
  };
}) {
  const { resourceUri, baseUrl, widgetOrigin, widgetUiCsp, widgetCompatCsp } = params;
  return {
    contents: [
      {
        uri: resourceUri,
        mimeType: "text/html;profile=mcp-app",
        text: loadUiHtml(baseUrl),
        _meta: {
          ui: {
            csp: widgetUiCsp,
            ...(widgetOrigin ? { domain: widgetOrigin } : {}),
          },
          "openai/widgetDescription": "Business Strategy Canvas Builder widget UI",
          "openai/widgetCSP": widgetCompatCsp,
          ...(widgetOrigin ? { "openai/widgetDomain": widgetOrigin } : {}),
        },
      },
    ],
  };
}

function createAppServer(baseUrl: string, trace?: RequestTrace): McpServer {
  const s3VideoOrigin = "https://mycanvasvideos.s3.amazonaws.com";
  const widgetOrigin = (() => {
    const raw = String(baseUrl || "").trim();
    if (!raw) return "";
    try {
      return new URL(raw).origin;
    } catch {
      return "";
    }
  })();
  const widgetUiCsp = {
    connectDomains: Array.from(new Set([widgetOrigin, s3VideoOrigin].filter(Boolean))),
    resourceDomains: Array.from(new Set([widgetOrigin, s3VideoOrigin].filter(Boolean))),
  };
  const widgetCompatCsp = {
    connect_domains: widgetUiCsp.connectDomains,
    resource_domains: widgetUiCsp.resourceDomains,
  };
  const server = new McpServer(
    {
      name: "business-canvas-chatkit",
      version: VERSION,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    }
  );

  // Register UI resource
  const legacyUiResourceBaseUri = buildLegacyUiResourceBaseUri(baseUrl);
  const readWidget = (resourceUri: string, requestedVersion: string) => {
    const result = buildUiResourceContents({ resourceUri, baseUrl, widgetOrigin, widgetUiCsp, widgetCompatCsp });
    console.info(JSON.stringify({
      event: "widget_resource_read",
      requested_version: requestedVersion,
      served_version: VERSION,
      bundle_loaded: result.contents[0].text.includes("data-ui-version="),
    }));
    return result;
  };

  server.registerResource(
    UI_RESOURCE_NAME,
    uiResourceUri,
    {
      mimeType: "text/html;profile=mcp-app",
      description: "Business Strategy Canvas Builder widget UI",
    },
    async () => readWidget(uiResourceUri, "stable")
  );

  server.registerResource(
    `${UI_RESOURCE_NAME}-versioned`,
    new ResourceTemplate(versionedResourceTemplate, { list: undefined }),
    {
      mimeType: "text/html;profile=mcp-app",
      description: "Previously published Business Strategy Canvas Builder widget addresses",
    },
    async (uri, { release }) => {
      if (typeof release !== "string" || !/^[0-9]{1,9}$/.test(release)) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Invalid widget version");
      }
      return readWidget(uri.toString(), `v${release}`);
    }
  );

  if (legacyUiResourceBaseUri) {
    server.registerResource(
      `${UI_RESOURCE_NAME}-legacy-absolute`,
      legacyUiResourceBaseUri,
      {
        mimeType: "text/html;profile=mcp-app",
        description: "Legacy absolute Business Strategy Canvas Builder widget UI",
      },
      async () => readWidget(legacyUiResourceBaseUri, "legacy-absolute")
    );

    for (const [index, template] of buildLegacyUiResourceTemplates(legacyUiResourceBaseUri).entries()) {
      server.registerResource(
        `${UI_RESOURCE_NAME}-legacy-template-${index + 1}`,
        template,
        {
          mimeType: "text/html;profile=mcp-app",
          description: "Legacy absolute Business Strategy Canvas Builder widget UI",
        },
        async (requestedUri) => readWidget(requestedUri.toString(), "legacy-absolute")
      );
    }
  }

  server.registerTool(
    "run_step",
    {
      title: "Business Strategy Canvas Builder",
      description:
        "Opens or continues an interactive Business Strategy Canvas. The entrepreneur defines the business, its purpose, customers, and strategic choices step by step in the canvas.",
      inputSchema: RunStepToolInputSchema,
      annotations: RUN_STEP_TOOL_ANNOTATIONS,
      outputSchema: RunStepToolStructuredContentOutputSchema,
      // Note: securitySchemes is in _meta per MCP SDK implementation requirements.
      // The MCP SDK does not support top-level securitySchemes in the current version.
      // This is included in the MCP response JSON that ChatGPT/OpenAI receives.
      _meta: {
        securitySchemes: RUN_STEP_TOOL_SECURITY_SCHEMES,
        ui: {
          resourceUri: uiResourceUri,
          visibility: ["model", "app"],
        },
        "openai/outputTemplate": uiResourceUri,
        "openai/widgetAccessible": true,
        "openai/toolInvocation/invoking": "Thinking...",
        "openai/toolInvocation/invoked": "Updated",
        contract: RUN_STEP_TOOL_CONTRACT_META,
      },
    },
    async (args, context) => {
      // v2 separates host metadata from the protocol envelope in both eras.
      const extra = { _meta: context.mcpReq._meta, requestInfo: context.http?.req };
      const normalizedStepId = normalizeStepId(args.current_step_id ?? "");
      const isFirstStart = isFirstStartStep(
        normalizedStepId,
        (args.state ?? {}) as Record<string, unknown>
      );
      trace?.mark("tool_entered");
      const correlationId = trace?.correlationId || resolveCorrelationIdFromExtra(extra);
      const traceId = resolveTraceIdFromExtra(extra) || correlationId;
      const localeFromExtra = resolveLocaleHintFromExtra(extra);
      const hostWidgetSessionId = normalizeHostWidgetSessionId(
        args.host_widget_session_id ?? resolveHostWidgetSessionIdFromExtra(extra)
      );
      const mergedLocale = mergeLocaleHintInputs(
        args.locale_hint,
        args.locale_hint_source,
        localeFromExtra
      );
      const idempotencyKey =
        normalizeIdempotencyKey(args.idempotency_key) ||
        resolveIdempotencyKeyFromExtra(extra) ||
        normalizeIdempotencyKey(
          (args.state as Record<string, unknown> | undefined)?.__client_action_id ?? ""
        );
      const handlerOutput = await runStepHandler({
        current_step_id: safeString(args.current_step_id ?? ""),
        user_message: safeString(args.user_message ?? ""),
        input_mode: args.input_mode,
        locale_hint: mergedLocale.locale_hint,
        locale_hint_source: mergedLocale.locale_hint_source,
        idempotency_key: idempotencyKey,
        correlation_id: correlationId,
        trace_id: traceId,
        host_widget_session_id: hostWidgetSessionId,
        state: (args.state ?? {}) as Record<string, unknown>,
      }, trace);
      trace?.mark("select_render_source");
      const structuredContent = handlerOutput.structuredContent;
      const meta = handlerOutput.meta;
      const structuredResult =
        structuredContent &&
        typeof structuredContent === "object" &&
        (structuredContent as any).result &&
        typeof (structuredContent as any).result === "object"
          ? ((structuredContent as any).result as Record<string, unknown>)
          : {};
      const metaWidgetResult =
        meta &&
        typeof meta === "object" &&
        (meta as any).widget_result &&
        typeof (meta as any).widget_result === "object"
          ? ((meta as any).widget_result as Record<string, unknown>)
          : null;
      const contentSource = metaWidgetResult || structuredResult;
      const renderSourceOrdering = readBootstrapOrdering(contentSource);
      const contentSourceState =
        contentSource && typeof contentSource === "object" && contentSource.state && typeof contentSource.state === "object"
          ? (contentSource.state as Record<string, unknown>)
          : {};
      const renderSource = metaWidgetResult
        ? "meta.widget_result"
        : (Object.keys(structuredResult).length > 0 ? "structuredContent.result" : "none");
      const renderSourceReasonCode = metaWidgetResult
        ? "meta_widget_result_authoritative"
        : (Object.keys(structuredResult).length > 0 ? "structured_content_result_fallback" : "render_source_missing");
      const renderSourceStepId =
        safeString(
          (contentSource as any)?.current_step_id ??
          contentSourceState.current_step ??
          normalizedStepId ??
          "step_0"
        ) || "step_0";
      logStructuredEvent(
        Object.keys(contentSource).length > 0 ? "info" : "error",
        "run_step_render_source_selected",
        {
          correlation_id: correlationId,
          trace_id: traceId,
          session_id: renderSourceOrdering.sessionId || safeString(contentSourceState.bootstrap_session_id),
          step_id: renderSourceStepId,
          contract_id: resolveContractIdFromRecord(contentSource || { state: args.state ?? {} }),
        },
        {
          render_source: renderSource,
          render_source_reason_code: renderSourceReasonCode,
          render_source_tuple_complete: !!(renderSourceOrdering.sessionId && renderSourceOrdering.epoch > 0),
          host_widget_session_id_present: renderSourceOrdering.hostWidgetSessionId ? "true" : "false",
        }
      );
      trace?.bind(renderSourceOrdering.sessionId);
      trace?.mark("build_content");
      const contentText = buildContentFromResult(contentSource, { isFirstStart });
      trace?.mark("tool_returned");
      return {
        content: [{ type: "text", text: contentText }],
        structuredContent,
        ...(meta ? { _meta: meta } : {}),
      };
    }
  );

  console.log("[mcp_tool_contract]", {
    run_step_visibility: ["model", "app"],
    run_step_output_template: true,
    ui_resource_uri: uiResourceUri,
    tool_contract_family_version: MCP_TOOL_CONTRACT_FAMILY_VERSION,
    run_step_input_schema_version: RUN_STEP_TOOL_INPUT_SCHEMA_VERSION,
    run_step_output_schema_version: RUN_STEP_TOOL_OUTPUT_SCHEMA_VERSION,
  });

  return server;
}

export { createAppServer };
