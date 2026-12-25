import { tmpdir } from "node:os";

import { expect, test } from "vitest";

import { protocolProcess, record } from "./protocol.js";

function start(script: string, receive: (message: Record<string, unknown>) => void = () => {}) {
  return protocolProcess({
    name: "Test agent",
    executable: process.execPath,
    args: ["-e", script],
    cwd: tmpdir(),
    env: process.env,
    jsonrpc: true,
    receive,
  });
}

test("a provider approval ID cannot consume a pending client request with the same ID", async () => {
  let observed: Record<string, unknown> | undefined;
  const agent = start(
    `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const m=JSON.parse(line);
      if(m.method==='turn/start') {
        process.stdout.write(JSON.stringify({id:m.id,method:'approval',params:{command:'test'}})+'\\n');
      } else if(m.result) {
        process.stdout.write(JSON.stringify({id:m.id,result:{completed:true}})+'\\n');
      }
    });`,
    (message) => {
      observed = message;
      agent.send({ jsonrpc: "2.0", id: message["id"], result: { decision: "accept" } });
    },
  );
  try {
    const result = await agent.request("turn/start", {});
    expect(observed?.["method"]).toBe("approval");
    expect(result).toEqual({ completed: true });
    agent.finish({ ok: true, cancelled: false, message: "Completed" });
    expect(await agent.done).toMatchObject({ ok: true, message: "Completed" });
  } finally {
    agent.cancel();
    await agent.done;
  }
});

test("cancellation rejects pending requests and waits for process close", async () => {
  const agent = start("setInterval(()=>{},1000)");
  const request = agent.request("waiting", {}, 0);
  const rejected = expect(request).rejects.toThrow("connection closed");
  agent.cancel();
  await rejected;
  expect(await agent.done).toMatchObject({ ok: false, cancelled: true });
  expect(() => agent.send({})).toThrow("closed");
});

test("malformed protocol output fails the process instead of leaving it running", async () => {
  const agent = start("process.stdout.write('invalid JSON\\n');setInterval(()=>{},1000)");
  expect(await agent.done).toMatchObject({ ok: false, cancelled: false });
});

test("UTF-8 characters survive output split between byte chunks", async () => {
  let text = "";
  const agent = start(
    `const b=Buffer.from(JSON.stringify({text:'🛠'})+'\\n');
     const i=b.indexOf(Buffer.from('🛠'))+2;
     process.stdout.write(b.subarray(0,i));
     setTimeout(()=>process.stdout.write(b.subarray(i)),20);
     setTimeout(()=>{},10000);`,
    (message) => {
      text = String(record(message)["text"]);
      agent.finish({ ok: true, cancelled: false, message: text });
    },
  );
  expect(await agent.done).toMatchObject({ ok: true, message: "🛠" });
});
