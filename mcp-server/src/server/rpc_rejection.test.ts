import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { httpServer } from "./http_routes.js";
import { captureBadRequests } from "./rpc_rejection.js";
import { timelines } from "./observation_timeline.js";

test("the actual MCP HTTP 400 reply distinguishes SDK errors, without request text", async t => {
  const events: Record<string,string>[] = [];
  const capture = (line: string) => {
    if (typeof line === "string" && line.startsWith("{")) events.push(JSON.parse(line));
  };
  t.mock.method(console,"log",capture);
  t.mock.method(console,"warn",capture);
  t.mock.method(console,"error",capture);
  const server = createServer(httpServer);
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const ping = {jsonrpc:"2.0",id:1,method:"ping"};
  const init = {jsonrpc:"2.0",id:2,method:"initialize",params:{protocolVersion:"2025-11-25",
    capabilities:{},clientInfo:{name:"PRIVATE",version:"1"}}};
  const cases: [unknown,string,number,string,string?][] = [
    [ping,"2099-12-01",-32602,"Invalid params: the MCP-Protocol-Version header","modern-header-without-claim"],
    [ping,"PRIVATE",-32602,"Invalid params: the MCP-Protocol-Version header","modern-header-without-claim"],
    [{...ping,PRIVATE:"PRIVATE"},"",-32600,"Bad Request: the request body is not a valid JSON-RPC message"],
    [{...ping,method:123,params:"PRIVATE"},"",-32600,"Bad Request: the request body is not a valid JSON-RPC message"],
    [[init,ping],"",-32600,"Invalid Request: Only one initialization request is allowed"],
    ["{PRIVATE","",-32700,"Parse error: Invalid JSON"],
  ];
  for (const [body,version,code,message,loggedMessage = message] of cases) {
    events.length=0;
    const r: Response = await fetch("http://127.0.0.1:"+address.port+"/mcp",{method:"POST",
      body:typeof body === "string" ? body : JSON.stringify(body),
      headers:{"content-type":"application/json",accept:"application/json, text/event-stream",
        ...(version ? {"mcp-protocol-version":version} : {})}});
    const json=await r.json() as {error:{code:number;message:string}};
    assert.equal(r.status,400);
    assert.equal(json.error.code,code);
    assert.ok(json.error.message.startsWith(message));
    const row=events.find(e=>e.event==="mcp_response_finished")!;
    assert.equal(row.rpc_error_code,json.error.code);
    assert.equal(row.rpc_error_message,loggedMessage);
    if(version) assert.equal(row.rpc_protocol,version==="PRIVATE"?"non_date":version);
    if(Array.isArray(body)) assert.equal(row.rpc_batch_methods,"initialize,ping");
    if(typeof body==="object" && body && "PRIVATE" in body) assert.equal(row.rpc_unexpected_fields,"other");
    if(typeof body==="object" && body && "method" in body && body.method===123) assert.match(row.rpc_schema_issues,/method=invalid_type/);
    const report=timelines([{...row,http_status:"400"}]);
    assert.equal(report.length,1);
    assert.equal(report[0].linked,false);
    if (loggedMessage === "modern-header-without-claim") {
      const diagnostic: Record<string, unknown> = report[0].events[0];
      assert.equal(diagnostic.rpc_validation_cell, loggedMessage);
      assert.equal(diagnostic.rpc_envelope_fields, "_meta");
      assert.equal(diagnostic.rpc_envelope_issue, "missing");
    }
    assert.ok(!JSON.stringify(events).includes("PRIVATE"));
  }
});

test("split writes preserve the response and redact unknown messages and details", async t => {
  let logged: Record<string,string|number> = {};
  const server=createServer((_req,res)=>{
    captureBadRequests(res,"",()=>undefined,d=>{logged=d;});
    res.writeHead(400,{"Content-Type":"application/json"});
    res.write('{"error":{"code":-32700,');
    res.end('"message":"PRIVATE","data":"PRIVATE"}}');
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  const address=server.address();
  assert.ok(address && typeof address!=="string");
  const r: Response = await fetch("http://127.0.0.1:"+address.port);
  assert.deepEqual(await r.json(),{error:{code:-32700,message:"PRIVATE",data:"PRIVATE"}});
  assert.equal(logged.rpc_error_code,-32700);
  assert.equal(logged.rpc_error_message,"unrecognized_error");
  assert.ok(!JSON.stringify(logged).includes("PRIVATE"));
});
