import { afterEach, expect, test } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverClaude, discoverCodexModels } from "./catalog.js";

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function run(body: string, timeout = 2000) {
  return discoverCodexModels(process.execPath, ["-e", body], timeout);
}
const listener = `require('node:readline').createInterface({input:process.stdin}).on('line', line => {
 const request = JSON.parse(line);
 const reply = result => process.stdout.write(JSON.stringify({id:request.id,result})+'\\n');
 if(request.method==='initialize') { reply({}); return; }
 if(request.method==='initialized') return;
 if(request.method!=='model/list') process.exit(7);
`;

test("initializes, paginates, filters hidden models, and preserves model effort order", async () => {
  const result = await run(
    listener +
      `
    if(!request.params.cursor) reply({data:[{model:'new-model',displayName:'New Model',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'max'},{reasoningEffort:'low'},{reasoningEffort:'max'}],defaultReasoningEffort:'low'}],nextCursor:'page2'});
    else reply({data:[{model:'hidden',hidden:true},{model:'fast',supportedReasoningEfforts:[]}],nextCursor:null});
  });`,
  );
  expect(result).toEqual({
    provider: "codex",
    models: [
      {
        id: "new-model",
        label: "New Model",
        isDefault: true,
        supportedEfforts: ["max", "low"],
        defaultEffort: "low",
      },
      { id: "fast", label: "fast", isDefault: false, supportedEfforts: [], defaultEffort: null },
    ],
  });
});
test("rejects malformed catalogs", async () => {
  await expect(run(listener + `reply({data:[{model:3}]}); });`)).rejects.toThrow(
    "invalid model catalog",
  );
});
test("rejects protocol errors", async () => {
  await expect(
    run(
      listener +
        `process.stdout.write(JSON.stringify({id:request.id,error:{message:'failed'}})+'\\n'); });`,
    ),
  ).rejects.toThrow("rejected");
});
test("rejects repeated page cursors", async () => {
  await expect(run(listener + `reply({data:[],nextCursor:'same'}); });`)).rejects.toThrow(
    "repeated",
  );
});
test("bounds discovery output", async () => {
  await expect(
    run(`process.stdout.write('x'.repeat(1000001));setInterval(()=>{},1000);`),
  ).rejects.toThrow("output limit");
});
test("reports missing executable and early exits", async () => {
  await expect(discoverCodexModels("/nonexistent/bottleneck-codex")).rejects.toThrow(
    "Could not start",
  );
  await expect(run("process.exit(1)")).rejects.toThrow("exited");
});
test("times out and terminates the discovery child", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bottleneck-catalog-"));
  directories.push(dir);
  const marker = join(dir, "terminated");
  await expect(
    run(
      `process.on('SIGTERM',()=>{require('node:fs').writeFileSync(${JSON.stringify(marker)},'yes');process.exit(0)});setInterval(()=>{},1000);`,
      300,
    ),
  ).rejects.toThrow("timed out");
  await expect.poll(() => readFileSync(marker, "utf8")).toBe("yes");
});

test("lists the exact Claude versions the installed CLI reports", async () => {
  const { catalog, aliases } = await discoverClaude(process.execPath, [
    "-e",
    `require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
      const request = JSON.parse(line);
      if (request.type !== "control_request" || request.request?.subtype !== "initialize") {
        process.exit(1);
      }
      console.log(JSON.stringify({
        type: "control_response",
        response: {
          request_id: request.request_id,
          subtype: "success",
          response: { models: [
            { value: "default", resolvedModel: "claude-opus-5-6" },
            { value: "opus", resolvedModel: "claude-opus-5-6", supportedEffortLevels: ["low", "high"] },
            { value: "sonnet", resolvedModel: "gateway-sonnet-v3" },
            { value: "haiku", resolvedModel: "claude-haiku-4-5-20251001" },
            { value: "claude-opus-5-5", resolvedModel: "claude-opus-5-5" },
            { value: "fable" },
          ] },
        },
      }));
    });`,
  ]);
  expect(catalog.models.map(({ id, label }) => [id, label])).toEqual([
    ["claude-opus-5-6", "Opus 5.6"],
    ["gateway-sonnet-v3", "gateway-sonnet-v3"],
    ["claude-haiku-4-5-20251001", "Haiku 4.5"],
    ["claude-opus-5-5", "Opus 5.5"],
  ]);
  expect(aliases.get("sonnet")).toBe("gateway-sonnet-v3");
  expect(catalog.models.find((model) => model.isDefault)).toMatchObject({
    id: "claude-opus-5-6",
    supportedEfforts: ["low", "high"],
    defaultEffort: "high",
  });
});

test("reports an error if the Claude CLI cannot list versions", async () => {
  await expect(discoverClaude("/nonexistent/bottleneck-claude")).rejects.toThrow(
    "Could not start Claude",
  );
});
