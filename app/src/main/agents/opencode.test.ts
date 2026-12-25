import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { splitCommitMessage } from "../execution/commit-message.js";
import type { SessionEvent, SessionRequest } from "./types.js";
import { listOpenCodeModels, openCodeAdapter } from "./opencode.js";

let cwd: string;
beforeAll(async () => {
  cwd = await mkdtemp(join(tmpdir(), "bottleneck-opencode-"));
});
afterAll(async () => rm(cwd, { recursive: true, force: true }));

async function fixture(name: string, source: string) {
  const path = join(cwd, name);
  await writeFile(path, `#!${process.execPath}\n${source}`, { mode: 0o755 });
  return path;
}

test("discovery preserves distinct connections and nested IDs", async () => {
  const executable = await fixture(
    "models",
    `
    if(process.argv.slice(2).join(" ") !== "models --standalone") process.exit(1);
    console.log("a/org/model\\nb/org/model\\na/org/model\\nignored");
  `,
  );
  expect(await listOpenCodeModels(executable)).toEqual(
    ["a", "b"].map((provider) => ({
      id: provider + "/org/model",
      label: provider + " / org/model",
      isDefault: false,
      supportedEfforts: [],
      defaultEffort: null,
    })),
  );
});

test("discovery explains missing CLI and empty connections", async () => {
  await expect(listOpenCodeModels(join(cwd, "missing"))).rejects.toThrow("Install OpenCode");
  await expect(listOpenCodeModels(await fixture("empty", ""))).rejects.toThrow("auth login");
});

async function session(name: string, promptScript?: string): Promise<SessionRequest> {
  const executable = await fixture(
    name,
    `
 const send=x=>console.log(JSON.stringify(x));
 let prompt;
 const sessionId="saved";
 const config=currentValue=>({configOptions:[{id:"model",currentValue,options:[{value:"b/org/model"}]}]});
 require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id,params,result}=JSON.parse(line);
 const reply=result=>send({id,result});
 if(method==="initialize")return reply({agentCapabilities:{sessionCapabilities:{resume:{},close:{}}}});
 if(method==="session/new")return reply({sessionId,...config("a/model")});
 if(method==="session/resume" && params.sessionId===sessionId)return reply(config("a/model"));
 if(method==="session/set_config_option")return reply(config(params.value));
 if(method==="session/close")return reply({});
 if(method==="session/prompt"){
 ${
   promptScript ??
   `
 prompt=id;
 send({method:"session/request_permission",id:99,params:{sessionId,toolCall:{title:"Edit"},options:[{kind:"allow_always",optionId:"always"},{kind:"allow_once",optionId:"once"},{kind:"reject_once",optionId:"no"}]}});
 `
 }
 return;
 }
 if(id===99){
 send({method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{text:result.outcome.optionId}}}});
 send({id:prompt,result:{stopReason:"end_turn",usage:{inputTokens:3,outputTokens:2}}});
 }
 });
 `,
  );
  return {
    executable,
    cwd,
    extraDirectories: [],
    model: "b/org/model",
    effort: null,
    prompt: "Run",
    permissionMode: "openCodeNative",
    sandbox: "workspace-write",
  };
}

test.each(["allow", "deny"] as const)(
  "OpenCode %s uses a single-use response and records usage",
  async (decision) => {
    const request = await session(decision);
    if (decision === "deny") request.resumeSessionId = "saved";
    const events: SessionEvent[] = [];
    request.permissions = {
      ready(mode, sandbox) {
        expect([mode, sandbox]).toEqual(["openCodeNative", false]);
      },
      async ask() {
        return { decision };
      },
      expire() {},
      modes() {},
      approvePlan() {},
    };
    const result = await openCodeAdapter.start(request, (event) => events.push(event)).done;
    expect(result).toMatchObject({ ok: true, message: decision === "allow" ? "once" : "no" });
    expect(events[0]?.sessionId).toBe("saved");
    expect(events.at(-1)?.tokens?.total).toBe(5);
  },
);

test("OpenCode saves long replies around tool calls and keeps the final commit subject", async () => {
  const progress = "a".repeat(15_999) + "🌊" + "b".repeat(17_000);
  const replyStart = "c".repeat(15_995) + "\nComm";
  const replyEnd = "it: Preserve long OpenCode replies\n";
  const request = await session(
    "long-reply",
    `
    const update = update => send({method: "session/update", params: {sessionId, update}});
    const message = text => update({sessionUpdate: "agent_message_chunk", content: {text}});
    message(${JSON.stringify(progress)});
    update({sessionUpdate: "tool_call", title: "Edit"});
    message(${JSON.stringify(replyStart)});
    message(${JSON.stringify(replyEnd)});
    reply({stopReason: "end_turn"});
    `,
  );
  const events: SessionEvent[] = [];
  const result = await openCodeAdapter.start(request, (event) => events.push(event)).done;
  const toolIndex = events.findIndex((event) => event.kind === "agent.command_started");
  expect(toolIndex).toBeGreaterThan(1);
  const beforeTool = events.slice(1, toolIndex).map((event) => event.message);
  const afterTool = events.slice(toolIndex + 1).map((event) => event.message);
  expect(beforeTool.join("")).toBe(progress);
  expect(beforeTool[1]).toMatch(/^🌊/);
  expect(afterTool.join("")).toBe(replyStart + replyEnd);
  expect([...beforeTool, ...afterTool].every((message) => message.length <= 16_000)).toBe(true);
  expect(result).toMatchObject({ ok: true, message: afterTool.at(-1) });
  expect(splitCommitMessage(result.message).commitMessage).toBe("Preserve long OpenCode replies");
});

test("OpenCode refuses missing models and unapproved launches", async () => {
  const request = await session("missing-model");
  expect(() => openCodeAdapter.start({ ...request, permissionMode: "default" }, () => {})).toThrow(
    "unsandboxed",
  );
  const result = await openCodeAdapter.start({ ...request, model: "gone/model" }, () => {}).done;
  expect(result.message).toContain("unavailable");
});

test("OpenCode stops while awaiting permission", async () => {
  const request = await session("cancel");
  let signal!: () => void;
  const pending = new Promise<void>((resolve) => {
    signal = resolve;
  });
  request.permissions = {
    ready() {},
    ask() {
      signal();
      return new Promise(() => {});
    },
    expire() {},
    modes() {},
    approvePlan() {},
  };
  const handle = openCodeAdapter.start(request, () => {});
  await pending;
  handle.cancel();
  expect((await handle.done).cancelled).toBe(true);
});
