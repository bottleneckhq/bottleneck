import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { claudeAdapter } from "./claude.js";
import { codexSessionAdapter } from "./codex-session.js";
import { grokAdapter } from "./grok.js";
import type { PermissionDecision, SessionPermissions, SessionRequest } from "./types.js";
import { createClient } from "#api";
import { uuidv7 } from "#schema";
import { openDatabase } from "../db/connection.js";
import { migrate } from "../db/migrate.js";
import { migrations } from "../db/migrations/index.js";
import { createTasksService } from "../services/tasks.js";
import { createSettingsService } from "../services/settings.js";
import { createProjectsService } from "../services/projects.js";
import { createEventsRepository } from "../repositories/events.js";
import { createExecutionStore } from "../execution/store.js";
import { createExecutionPermissions } from "../execution/permissions.js";
import { createDispatcher } from "../execution/dispatcher.js";
import { createHandlers } from "../handlers.js";
import { handleInvoke } from "../ipc/router.js";

let root: string;
let fixture: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "bottleneck-native-"));
  fixture = join(root, "fixture-agent");
  await writeFile(
    fixture,
    `#!${process.execPath}
const fs=require('node:fs');
const readline=require('node:readline');
const send=x=>process.stdout.write(JSON.stringify(x)+'\\n');
const args=process.argv.slice(2);
let promptId,protocol,original;
const result=(ok=true)=>{
 if(protocol==='claude'){
 const message={id:'msg',model:'opus',usage:{input_tokens:2,cache_read_input_tokens:10,cache_creation_input_tokens:5,cache_creation:{ephemeral_1h_input_tokens:5}}};
 send({type:'assistant',message});send({type:'assistant',message});
 send({type:'assistant',parent_tool_use_id:'tool',message:{...message,id:'child'}});
 }else if(protocol!=='grok')send({method:'thread/tokenUsage/updated',params:{threadId:'thread',turnId:'turn',tokenUsage:{last:{inputTokens:17,cachedInputTokens:10},total:{inputTokens:80,outputTokens:20}}}});
 if(protocol==='claude')send({type:'result',subtype:ok?'success':'error_during_execution',is_error:!ok,result:ok?'Done':'Denied',usage:{input_tokens:2,output_tokens:3}});
 else if(protocol==='grok'){send({jsonrpc:'2.0',method:'session/update',params:{sessionId:'grok-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Done'}}}});send({jsonrpc:'2.0',id:promptId,result:{stopReason:'end_turn'}});}
 else {send({method:'item/completed',params:{threadId:'thread',item:{type:'agentMessage',text:'Done'}}});send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});}
};
const approval=(prefix='')=>{
 if(protocol==='claude')send({type:'control_request',request_id:'permission',request:{subtype:'can_use_tool',tool_name:'Write',input:{file_path:process.cwd()+'/sentinel'}}});
 else if(protocol==='grok')send({jsonrpc:'2.0',id:99,method:'session/request_permission',params:{sessionId:'grok-session',toolCall:{title:'Write sentinel'},options:[{kind:'allow_once',optionId:'yes'},{kind:'reject_once',optionId:'no'}]}});
 else process.stdout.write(prefix+JSON.stringify({id:99,method:'item/commandExecution/requestApproval',params:{threadId:'thread',turnId:'turn',command:'write sentinel',additionalPermissions:original==='unscoped'?null:{fileSystem:{write:[process.cwd()+'/sentinel']}}}})+'\\n');
};
readline.createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);
 if(m.type==='control_request') {
  protocol='claude';send({type:'control_response',response:{subtype:'success',request_id:m.request_id,response:{commands:[{name:'compact'}]}}});return;
 }
 if(m.type==='user'){
  fs.writeFileSync('claude-memory.txt',process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY??'');
  original=m.message.content;
  send({type:'system',subtype:'init',session_id:'claude-session',model:'claude-opus-5-5',permissionMode:args[args.indexOf('--permission-mode')+1]});
  if(original==='/compact'){
   if(m.session_id==='claude-session')send({type:'system',subtype:'compact_boundary'});
   result();return;
  }
  send({type:'control_request',request_id:'hook',request:{subtype:'hook_callback',callback_id:'sandbox-boundary',input:{hook_event_name:'PreToolUse',tool_name:'Write',tool_input:{file_path:original==='outside'?process.cwd()+'/../outside':process.cwd()+'/sentinel'}}}});return;
 }
 if(m.type==='control_response') {
  const r=m.response;
  if(r.request_id==='hook'){if(r.response.hookSpecificOutput?.permissionDecision==='deny')result(false);else approval();}
  else if(r.request_id==='permission'){if(r.response.behavior==='allow')fs.writeFileSync('sentinel','allowed');result();}
  return;
 }
 if(m.method==='initialize') {protocol=args.includes('app-server')?'codex':'grok';send({id:m.id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});return;}
 if(m.method==='initialized')return;
 if(m.method==='thread/start'||m.method==='thread/resume'||m.method==='thread/fork') {fs.writeFileSync('thread.json',line);send({id:m.id,result:{thread:{id:'thread'},model:m.params.model||'fixture-model',sandbox:{type:m.params.model==='unsafe'?'dangerFullAccess':m.params.sandbox==='read-only'?'readOnly':'workspaceWrite'},approvalPolicy:m.params.approvalPolicy}});return;}
 if(m.method==='thread/compact/start'){
  send({id:m.id,result:{}});
  send({method:'item/started',params:{threadId:m.params.threadId,item:{type:'contextCompaction'}}});
  send({method:'thread/tokenUsage/updated',params:{threadId:m.params.threadId,tokenUsage:{total:{inputTokens:2000,outputTokens:150},last:{totalTokens:300},modelContextWindow:1000}}});
  send({method:'item/completed',params:{threadId:m.params.threadId,item:{type:'contextCompaction'}}});
  send({method:'turn/completed',params:{threadId:m.params.threadId,turn:{status:'completed'}}});return;
 }
 if(m.method==='turn/start'){
  original=m.params.input[0].text;const ack=JSON.stringify({id:m.id,result:{turn:{id:'turn'}}})+'\\n';
  if(original.startsWith('proposed-plan')){
   process.stdout.write(ack);
   if(original==='proposed-plan-with-commentary')send({method:'item/completed',params:{threadId:'thread',item:{type:'agentMessage',text:'I will trace the ownership check.',phase:'commentary'}}});
   send({method:'item/started',params:{threadId:'thread',item:{id:'plan',type:'plan',text:''}}});
   send({method:'item/plan/delta',params:{threadId:'thread',itemId:'plan',delta:'Incomplete draft'}});
   send({method:'item/completed',params:{threadId:'thread',item:{id:'plan',type:'plan',text:'# Protect persisted ownership\\n\\nBlock all redeploys.'}}});
   send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'completed'}}});return;
  }
  if(original==='switch'){process.stdout.write(ack);return;}approval(ack);return;
 }
 if(m.method==='turn/interrupt'){send({id:m.id,result:{}});send({method:'turn/completed',params:{threadId:'thread',turn:{id:'turn',status:'interrupted'}}});return;}
 if(m.method==='session/new'||m.method==='session/load'){send({id:m.id,result:{sessionId:'grok-session',modes:{currentModeId:'default',availableModes:['default','plan','auto','bypassPermissions'].map(id=>({id,name:id}))}}});return;}
 if(m.method==='session/set_mode'){send({id:m.id,result:{}});return;}
 if(m.method==='session/prompt'){promptId=m.id;approval();return;}
 if(m.id===99&&m.result){
  const allowed=m.result.decision==='accept'||m.result.outcome?.optionId==='yes';
  if(allowed)fs.writeFileSync('sentinel','allowed');result();return;
 }
});
`,
    { mode: 0o755 },
  );
});
afterAll(async () => rm(root, { recursive: true, force: true }));

function request(provider: "claude" | "codex" | "grok", prompt = "write") {
  let decide!: (decision: PermissionDecision) => void;
  const permissions: SessionPermissions = {
    ready: vi.fn(),
    modes: vi.fn(),
    expire: vi.fn(),
    approvePlan: vi.fn(),
    ask: vi.fn(
      () =>
        new Promise<PermissionDecision>((resolve) => {
          decide = resolve;
        }),
    ),
  };
  const input: SessionRequest = {
    executable: fixture,
    cwd: root,
    extraDirectories: [],
    sandbox: "workspace-write",
    permissionMode: provider === "claude" ? "manual" : "default",
    model: "fixture-model",
    effort: "high",
    prompt,
    permissions,
  };
  return { input, permissions, decide: (value: PermissionDecision) => decide(value) };
}

test.each(["claude", "codex", "grok"] as const)(
  "%s holds the exact pending action, then resumes it after one decision",
  async (provider) => {
    await rm(join(root, "sentinel"), { force: true });
    const f = request(provider);
    const adapter =
      provider === "claude"
        ? claudeAdapter
        : provider === "codex"
          ? codexSessionAdapter
          : grokAdapter;
    const onEvent = vi.fn();
    const session = adapter.start(f.input, onEvent);
    try {
      await vi.waitFor(() => expect(f.permissions.ask).toHaveBeenCalledTimes(1));
      await expect(readFile(join(root, "sentinel"), "utf8")).rejects.toThrow();
      expect(f.permissions.ready).toHaveBeenCalledWith(
        provider === "claude" ? "manual" : "default",
        true,
      );
      if (provider === "claude")
        expect(onEvent).toHaveBeenCalledWith({
          kind: "run.session",
          message: "Claude session started with claude-opus-5-5",
          sessionId: "claude-session",
          model: "claude-opus-5-5",
        });
      f.decide({ decision: "allow" });
      expect(await session.done).toMatchObject({ ok: true });
      if (provider !== "grok") {
        const observations = onEvent.mock.calls.filter(([event]) => event.kind === "session.cache");
        expect(observations).toHaveLength(1);
        expect(observations[0]?.[0].cache).toMatchObject({
          contextTokens: 17,
          reads: 10,
          lifetimeMs: provider === "claude" ? 3600000 : null,
        });
        if (provider === "codex")
          expect(onEvent).toHaveBeenCalledWith(
            expect.objectContaining({
              kind: "run.usage",
              tokens: { input: 80, output: 20, total: 100 },
            }),
          );
      }
      expect(await readFile(join(root, "sentinel"), "utf8")).toBe("allowed");
    } finally {
      session.cancel();
      await session.done;
    }
  },
);

test("Claude's file-tool boundary is enforced before an outside write can request approval", async () => {
  const f = request("claude", "outside");
  f.input.permissionMode = "bypassPermissions";
  const session = claudeAdapter.start(f.input, vi.fn());
  expect(await session.done).toMatchObject({ ok: false, message: "Denied" });
  expect(f.permissions.ask).not.toHaveBeenCalled();
});

test.each(["codex", "claude"] as const)(
  "%s confirms native session compaction",
  async (provider) => {
    const { input } = request(provider);
    const onEvent = vi.fn();
    const adapter = provider === "codex" ? codexSessionAdapter : claudeAdapter;
    const session = adapter.start(
      {
        ...input,
        compact: true,
        resumeSessionId: provider === "codex" ? "thread" : "claude-session",
      },
      onEvent,
    );
    expect(await session.done).toMatchObject({ ok: true });
    expect(onEvent).toHaveBeenCalledWith({
      kind: "agent.context_compacted",
      message: "Context compacted",
    });
    if (provider === "codex")
      expect(onEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          tokens: { input: 2000, output: 150, total: 2150 },
          context: { used: 300, limit: 1000 },
        }),
      );
  },
);

test.each([undefined, "thread"])(
  "Codex gets launch instructions on new and resumed threads (%s)",
  async (resumeSessionId) => {
    const run = async (instructions?: string) => {
      const f = request("codex", "proposed-plan");
      await codexSessionAdapter.start(
        {
          ...f.input,
          ...(resumeSessionId ? { resumeSessionId } : {}),
          ...(instructions ? { instructions } : {}),
        },
        vi.fn(),
      ).done;
      return JSON.parse(await readFile(join(root, "thread.json"), "utf8")).params;
    };
    expect(await run("You are Bot")).toMatchObject({ developerInstructions: "You are Bot" });
    expect(await run()).not.toHaveProperty("developerInstructions");
  },
);

test("Codex forks a thread up to a turn", async () => {
  const f = request("codex", "proposed-plan");
  const fork = { ...f.input, forkAt: "turn-1" };
  const start = (resumeSessionId: string) =>
    codexSessionAdapter.start({ ...fork, resumeSessionId }, vi.fn()).done;
  expect(await start("original")).toMatchObject({ ok: true });
  expect(JSON.parse(await readFile(join(root, "thread.json"), "utf8"))).toMatchObject({
    method: "thread/fork",
    params: { threadId: "original", lastTurnId: "turn-1", cwd: root },
  });
  // Continuing the original would add the fork's messages to it.
  expect(await start("thread")).toMatchObject({ ok: false });
});

test("Claude can't write files or ask for approval in a side question", async () => {
  const f = request("claude");
  const ask = vi.fn(async () => ({ decision: "allow" as const }));
  const session = claudeAdapter.start(
    { ...f.input, permissionMode: "manual", aside: true, permissions: { ...f.permissions, ask } },
    vi.fn(),
  );
  expect(await session.done).toMatchObject({ ok: false });
  expect(ask).not.toHaveBeenCalled();
});

test("Codex copies a whole thread for a side question, read-only and outside Plan mode", async () => {
  const f = request("codex", "proposed-plan");
  // Without a chosen mode, the sandbox decides it.
  delete f.input.permissionMode;
  const start = (resumeSessionId: string) =>
    codexSessionAdapter.start(
      { ...f.input, sandbox: "read-only", aside: true, copySession: true, resumeSessionId },
      vi.fn(),
    ).done;
  expect(await start("original")).toMatchObject({ ok: true });
  const thread = JSON.parse(await readFile(join(root, "thread.json"), "utf8"));
  expect(thread).toMatchObject({
    method: "thread/fork",
    params: { threadId: "original", sandbox: "read-only" },
  });
  // Codex refuses to cut at a turn that is still running, but copies what it has done.
  expect(thread.params).not.toHaveProperty("lastTurnId");
  expect(await start("thread")).toMatchObject({ ok: false });
});

test("Claude refuses a fork that continues the original session", async () => {
  const { input } = request("claude");
  const session = claudeAdapter.start(
    { ...input, resumeSessionId: "claude-session", forkAt: "message" },
    vi.fn(),
  );
  expect(await session.done).toMatchObject({ ok: false });
});

test("a run with its own memory turns off the provider's", async () => {
  // Someone may launch the app with this already set.
  vi.stubEnv("CLAUDE_CODE_DISABLE_AUTO_MEMORY", undefined);
  try {
    const run = async (provider: "claude" | "codex", own: Partial<SessionRequest>) => {
      const adapter = provider === "claude" ? claudeAdapter : codexSessionAdapter;
      const f = request(provider, provider === "claude" ? "/compact" : "proposed-plan");
      await adapter.start({ ...f.input, ...own }, vi.fn()).done;
      return readFile(
        join(root, provider === "claude" ? "claude-memory.txt" : "thread.json"),
        "utf8",
      );
    };
    const off = { providerMemory: false } as const;
    expect(await run("claude", {})).toBe("");
    expect(await run("claude", off)).toBe("1");
    expect(await run("codex", {})).not.toContain("memories.");
    for (const permissionMode of ["default", "fullAccess"])
      expect(
        JSON.parse(await run("codex", { ...off, permissionMode })).params.config,
      ).toMatchObject({
        "memories.use_memories": false,
        "memories.generate_memories": false,
      });
  } finally {
    vi.unstubAllEnvs();
  }
});

test("Codex refuses a provider that reports an unbounded sandbox", async () => {
  const f = request("codex");
  f.input.model = "unsafe";
  const session = codexSessionAdapter.start(f.input, vi.fn());
  expect(await session.done).toMatchObject({ ok: false });
  expect(f.permissions.ready).not.toHaveBeenCalled();
});

test.each(["proposed-plan", "proposed-plan-with-commentary"])(
  "Codex publishes the completed plan as the final output (%s)",
  async (prompt) => {
    const f = request("codex", prompt);
    f.input.permissionMode = "plan";
    const onEvent = vi.fn();
    const session = codexSessionAdapter.start(f.input, onEvent);
    const plan = "# Protect persisted ownership\n\nBlock all redeploys.";
    expect(await session.done).toMatchObject({ ok: true, message: plan });
    expect(onEvent).toHaveBeenLastCalledWith({ kind: "agent.message", message: plan });
    expect(onEvent.mock.calls.some(([event]) => event.message === "Incomplete draft")).toBe(false);
  },
);

test("Codex does not make an unscoped exec escalation approvable", async () => {
  const f = request("codex", "unscoped");
  const session = codexSessionAdapter.start(f.input, vi.fn());
  await vi.waitFor(() => expect(f.permissions.ask).toHaveBeenCalledTimes(1));
  expect(f.permissions.ask).toHaveBeenCalledWith(expect.objectContaining({ canAllow: false }));
  f.decide({ decision: "deny" });
  expect(await session.done).toMatchObject({ ok: true });
});

test("Codex interrupts its active turn and confirms Plan before exposing the next request", async () => {
  const f = request("codex", "switch");
  const session = codexSessionAdapter.start(f.input, vi.fn());
  try {
    await vi.waitFor(() => expect(f.permissions.ready).toHaveBeenCalledWith("default", true));
    await session.setMode!("plan");
    await vi.waitFor(() => expect(f.permissions.ask).toHaveBeenCalledTimes(1));
    expect(f.permissions.ready).toHaveBeenLastCalledWith("plan", true);
    expect(f.permissions.ask).toHaveBeenCalledWith(expect.objectContaining({ canAllow: false }));
    f.decide({ decision: "deny" });
    expect(await session.done).toMatchObject({ ok: true });
  } finally {
    session.cancel();
    await session.done;
  }
});

test("stopping while Claude waits does not run the pending write", async () => {
  await rm(join(root, "sentinel"), { force: true });
  const f = request("claude");
  const session = claudeAdapter.start(f.input, vi.fn());
  await vi.waitFor(() => expect(f.permissions.ask).toHaveBeenCalledTimes(1));
  session.cancel();
  expect(await session.done).toMatchObject({ cancelled: true });
  await expect(readFile(join(root, "sentinel"), "utf8")).rejects.toThrow();
});

test("public API → native process → live approval → one resumed action → persisted review state", async () => {
  const db = openDatabase(":memory:");
  migrate(db, migrations);
  const deviceId = uuidv7();
  const tasks = createTasksService(db, deviceId),
    settings = createSettingsService(db, deviceId);
  const store = createExecutionStore(db, deviceId, tasks, settings);
  const permissions = createExecutionPermissions(db, tasks, settings, store);
  const dispatcher = createDispatcher(store, codexSessionAdapter, vi.fn(), vi.fn(), permissions);
  const handlers = createHandlers({
    appVersion: "0.0.0",
    projects: createProjectsService(db, deviceId),
    tasks,
    settings,
    events: createEventsRepository(db),
    runs: store.runs,
    permissions,
    onTasksChanged: dispatcher.tick,
  });
  const client = createClient({
    clientVersion: "0.0.0",
    transport: async (request) => {
      const result = await handleInvoke(handlers, request, true);
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    },
  });
  db.prepare("INSERT INTO cli_executable_device_local VALUES (?, ?, ?, ?)").run(
    deviceId,
    "codex",
    fixture,
    Date.now(),
  );
  try {
    const { project } = await client.call("projects.create", { name: "Native", repoPath: root });
    const { task } = await client.call("tasks.create", {
      projectId: project.id,
      provider: "codex",
      model: "fixture-model",
      title: "Check",
      body: "Write a sentinel",
    });
    await client.call("tasks.setPermissionMode", { id: task.id, mode: "default" });
    expect(store.runs.list()).toHaveLength(0);
    await client.call("tasks.update", { id: task.id, status: "queued" });
    await vi.waitFor(() => expect(permissions.get(task.id).requests).toHaveLength(1));
    const state = await client.call("tasks.execution", { id: task.id });
    expect(state).toMatchObject({ effectiveMode: "default", sandboxEnabled: true });
    expect(tasks.get(task.id)).toMatchObject({
      status: "needs_input",
      needsInputReason: "permission",
    });
    await expect(client.call("tasks.update", { id: task.id, status: "queued" })).rejects.toThrow(
      "pending permission",
    );
    await client.call("tasks.resolveApproval", {
      id: task.id,
      requestId: state.requests[0]!.id,
      decision: "allow",
    });
    await vi.waitFor(() => expect(tasks.get(task.id).status).toBe("pending_approval"));
    expect(store.runs.list()).toHaveLength(1);
    expect((await client.call("tasks.execution", { id: task.id })).requests).toEqual([]);
    const events = (await client.call("events.list", { taskId: task.id })).events;
    expect(events.some((event) => event.kind === "permission.allowed")).toBe(true);
    expect(events.some((event) => event.kind === "permission.effective")).toBe(true);
    await client.call("tasks.setPermissionMode", { id: task.id, mode: "plan" });
    expect(store.runs.list()).toHaveLength(1);
  } finally {
    await dispatcher.stop();
    db.close();
  }
});
