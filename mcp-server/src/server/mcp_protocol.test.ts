import assert from "node:assert/strict";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { httpServer } from "./http_routes.js";

const version = "2026-07-28";

async function start(t: TestContext) {
  const events: Record<string, unknown>[] = [];
  const capture = (line: string) => {
    if (typeof line === "string" && line.startsWith("{")) events.push(JSON.parse(line));
  };
  for (const method of ["log", "info", "warn", "error"] as const) t.mock.method(console, method, capture);
  const server = createServer(httpServer);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { url: new URL("http://127.0.0.1:" + address.port + "/mcp"), events };
}

test("both MCP handshakes preserve the widget, host metadata and completion logs", async t => {
  const { url, events } = await start(t);
  const oldKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "local-offline-fixture";
  t.after(() => {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  });
  const html: string[] = [];
  for (const mode of ["auto", "legacy"] as const) {
    events.length = 0;
    const client = new Client({ name: "canvas-test", version: "1" }, { versionNegotiation: { mode } });
    try {
      await client.connect(new StreamableHTTPClientTransport(url));
      assert.equal(client.getProtocolEra(), mode === "auto" ? "modern" : "legacy");
      const tool = (await client.listTools()).tools.find(tool => tool.name === "run_step");
      const uri = tool?._meta?.["openai/outputTemplate"];
      assert.equal(uri, "ui://widget/business-canvas-step-card.html");
      const [content] = (await client.readResource({ uri })).contents;
      assert.ok("text" in content && typeof content.text === "string" && content.text.includes("data-ui-version="));
      html.push(content.text);
      const host = "session_" + mode + "_0123456789";
      let state: Record<string, string> = { language: "nl", locale: "nl-NL", language_locked: "true" };
      for (const [i, msg] of ["Venture: Fietsenwinkel voor gezinnen | Name: Fietsproef | Status: existing",
        "ACTION_START", "ACTION_STEP0_READY_START"].entries()) {
        const response = await client.callTool({ name: "run_step",
          _meta: { "openai/widgetSessionId": host, "openai/locale": "nl-NL" },
          arguments: { current_step_id: "step_0", input_mode: i ? "widget" : "chat", user_message: msg,
            state: i ? { ...state, started: "true" } : state } });
        const widget = response._meta?.widget_result as { ok: boolean; state: Record<string, string> };
        assert.equal(widget.ok, true);
        state = widget.state;
        assert.equal(state.host_widget_session_id, host);
        assert.equal(state.language, "nl");
        assert.equal(state.current_step, i === 2 ? "dream" : "step_0");
        assert.equal(Number(state.response_seq), i + 1);
      }
      const rows = events.filter(e => e.event === "mcp_response_finished");
      const opening = mode === "auto" ? ["server/discover"] : ["initialize", "notifications/initialized"];
      assert.deepEqual(rows.map(e => e.rpc_method), [...opening, "tools/list", "resources/read", ...Array(3).fill("tools/call")]);
      for (const row of rows) {
        if (mode === "auto") assert.equal(row.rpc_protocol, version);
        assert.equal(row.http_status, row.rpc_method === "notifications/initialized" ? 202 : 200);
        if (row.http_status === 200) assert.equal(row.rpc_result, "result");
        assert.equal(row.timed_out, false);
      }
      assert.equal(events.filter(e => e.event === "mcp_trace_error").length, 0);
    } finally { await client.close(); }
  }
  assert.equal(html[0], html[1]);
});

test("v2 records the specific rejected header or envelope field without its value", async t => {
  const { url, events } = await start(t);
  const probe = { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: {
    "io.modelcontextprotocol/protocolVersion": version,
    "io.modelcontextprotocol/clientInfo": { name: "PRIVATE", version: "1" },
    "io.modelcontextprotocol/clientCapabilities": {},
  } } };
  const call = { ...probe, method: "tools/call", params: { ...probe.params, name: "run_step" } };
  const cases: [unknown, string, string, string, string, number][] = [
    [{ ...probe, params: { _meta: { "io.modelcontextprotocol/protocolVersion": version } } },
      version, probe.method, "", "envelope-invalid", -32602],
    [probe, "", probe.method, "", "version-header-missing", -32020],
    [probe, version, "", "", "method-header-missing", -32020],
    [probe, version, "PRIVATE", "", "method-header-mismatch", -32020],
    [probe, "2025-11-25", probe.method, "", "header-body-version-mismatch", -32020],
    [call, version, call.method, "", "name-header-missing", -32020],
    [call, version, call.method, "PRIVATE", "name-header-mismatch", -32020],
  ];
  for (const [body, protocol, method, name, cell, code] of cases) {
    events.length = 0;
    const r = await fetch(url, { method: "POST", body: JSON.stringify(body), headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream",
      ...(protocol && { "mcp-protocol-version": protocol }), ...(method && { "mcp-method": method }),
      ...(name && { "mcp-name": name }),
    } });
    assert.equal(r.status, 400);
    assert.equal((await r.json()).error.code, code);
    const row = events.find(e => e.event === "mcp_response_finished")!;
    assert.equal(row.rpc_error_code, code);
    assert.equal(row.rpc_error_message, cell);
    assert.equal(row.rpc_validation_cell, cell);
    if (cell === "envelope-invalid") {
      assert.equal(row.rpc_envelope_fields, "io.modelcontextprotocol/clientCapabilities");
      assert.equal(row.rpc_envelope_issue, "missing");
    }
    assert.ok(!JSON.stringify(events).includes("PRIVATE"));
  }
});
