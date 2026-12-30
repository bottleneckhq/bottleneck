import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { claudeAdapter } from "./claude.js";
import { codexSessionAdapter } from "./codex-session.js";
import { grokAdapter } from "./grok.js";
import { openCodeAdapter } from "./opencode.js";
import type { SessionEvent, SessionPermissions, SessionRequest } from "./types.js";

let root: string;
let executable: string;
/** Longer than a reply is usually kept, with something at its end that must survive. */
const reply = `${"x".repeat(20_000)}END`;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bottleneck-proposal-"));
  executable = join(root, "agent");
  await writeFile(
    executable,
    `#!${process.execPath}
const args=process.argv.slice(2);
const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
const reply=${JSON.stringify(reply)};
const sessionId='session';
const claudeDone=()=>{
 send({type:'assistant',message:{id:'m',content:[{type:'text',text:reply}]}});
 send({type:'result',subtype:'success',result:reply});
};
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type==='control_request')return send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{}}});
 if(m.type==='user'){
  const mode=args[args.indexOf('--permission-mode')+1];
  send({type:'system',subtype:'init',session_id:sessionId,permissionMode:mode});
  if(mode==='plan')return send({type:'control_request',request_id:'exit',request:{subtype:'can_use_tool',tool_name:'ExitPlanMode',input:{plan:'Again'}}});
  return claudeDone();
 }
 if(m.type==='control_response')return claudeDone();
 if(m.method==='initialize')return send({id:m.id,result:{protocolVersion:1,agentCapabilities:{loadSession:true,sessionCapabilities:{}}}});
 if(m.method==='thread/start')return send({id:m.id,result:{thread:{id:'thread'},model:'m',sandbox:{type:'workspaceWrite'},approvalPolicy:m.params.approvalPolicy}});
 if(m.method==='turn/start'){
  send({id:m.id,result:{turn:{id:'turn'}}});
  send({method:'item/completed',params:{threadId:'thread',item:{type:'agentMessage',text:reply}}});
  return send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});
 }
 if(m.method==='session/new')return send({id:m.id,result:{sessionId}});
 if(m.method==='session/prompt'){
  for(const text of [reply.slice(0,15000),reply.slice(15000)])
   send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
  send({id:m.id,result:{stopReason:'end_turn'}});
 }
});
`,
    { mode: 0o755 },
  );
});
afterAll(async () => rm(root, { recursive: true, force: true }));

function request(permissionMode: string, own: Partial<SessionRequest> = {}) {
  const permissions = {
    ready: vi.fn(),
    modes: vi.fn(),
    expire: vi.fn(),
    approvePlan: vi.fn(),
    ask: vi.fn(async () => ({ decision: "deny" as const })),
  } satisfies SessionPermissions;
  const input: SessionRequest = {
    executable,
    cwd: root,
    extraDirectories: [],
    sandbox: permissionMode === "plan" ? "read-only" : "workspace-write",
    permissionMode,
    model: null,
    effort: null,
    prompt: "Split it",
    permissions,
    ...own,
  };
  return { input, permissions };
}

test.each([
  ["claude", claudeAdapter, "manual"],
  ["codex", codexSessionAdapter, "default"],
  ["grok", grokAdapter, "default"],
  ["opencode", openCodeAdapter, "openCodeNative"],
] as const)(
  "%s keeps a long list of tasks whole, but not other replies",
  async (_n, adapter, mode) => {
    const run = async (own: Partial<SessionRequest>) => {
      const events: SessionEvent[] = [];
      const result = await adapter.start(request(mode, own).input, (event) => events.push(event))
        .done;
      expect(result.ok).toBe(true);
      const messages = events.filter(({ kind }) => kind === "agent.message");
      return {
        result: result.message,
        longest: Math.max(...messages.map((e) => e.message.length)),
      };
    };
    expect(await run({ proposal: "required" })).toEqual({ result: reply, longest: reply.length });
    const usual = await run({});
    expect(usual.result.length).toBeLessThanOrEqual(16_000);
    expect(usual.longest).toBeLessThanOrEqual(16_000);
  },
);

test("Claude doesn't ask to approve another plan while it lists tasks", async () => {
  const listing = request("plan", { proposal: "required" });
  expect(await claudeAdapter.start(listing.input, vi.fn()).done).toMatchObject({ ok: true });
  expect(listing.permissions.ask).not.toHaveBeenCalled();

  // Once the user has replied, they may want a plan after all.
  const replied = request("plan", { proposal: "optional" });
  await claudeAdapter.start(replied.input, vi.fn()).done;
  expect(replied.permissions.ask).toHaveBeenCalledOnce();
});
