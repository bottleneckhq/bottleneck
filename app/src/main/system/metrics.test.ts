import { operations } from "#api";
import { expect, test, vi } from "vitest";

import { cpuUsage, createSystemMetrics, type AgentProcess } from "./metrics.js";

const taskId = "01a15bc1-f400-7529-9f16-c16b4dcfff07";

/** A Mac whose commands print `output`, with a clock that only moves when told to. */
function setup(output: Record<string, string>, agents: AgentProcess[] = []) {
  const clock = { now: 1_000_000 };
  const run = vi.fn((file: string) => {
    const text = output[file.slice(file.lastIndexOf("/") + 1)];
    return text === undefined ? Promise.reject(new Error("failed")) : Promise.resolve(text);
  });
  const metrics = createSystemMetrics({
    agentProcesses: () => agents,
    run,
    now: () => clock.now,
    wait: (ms) => Promise.resolve((clock.now += ms)),
    platform: "darwin",
    self: 100,
  });
  const runs = (name: string) =>
    run.mock.calls.filter(([file]) => file.endsWith(`/${name}`)).length;
  return { clock, metrics, output, runs };
}
const row = (pid: number, parent: number, group: number, time: string, command: string) =>
  `${pid} ${parent} ${group} 10 ${time} ${command}`;
const find = async (fixture: ReturnType<typeof setup>, pid: number) =>
  (await fixture.metrics.read()).processes?.find((process) => process.pid === pid);

test("CPU use is the busy share of the time since the last sample", () => {
  expect(
    cpuUsage(
      [
        { busy: 10, total: 100 },
        { busy: 0, total: 100 },
      ],
      [
        { busy: 60, total: 200 },
        { busy: 0, total: 200 },
      ],
    ),
  ).toEqual({ usagePercent: 25, cores: [50, 0] });
});

test("process CPU compares samples, and never blames a program for a reused PID", async () => {
  const f = setup({
    ps: [
      row(10, 1, 10, "1:00.00", "/usr/bin/a"),
      row(11, 1, 11, "9:00.00", "/usr/bin/b"),
      row(12, 1, 12, "9:00.00", "/usr/bin/c"),
    ].join("\n"),
  });
  expect((await find(f, 10))?.cpuPercent).toBe(0);
  f.clock.now += 2000;
  f.output["ps"] = [
    row(10, 1, 10, "1:03.00", "/usr/bin/a"),
    row(11, 1, 11, "20:00.00", "/usr/bin/other"),
    row(12, 1, 12, "0:01.00", "/usr/bin/c"),
    row(13, 1, 13, "0:01.00", "/usr/bin/new"),
  ].join("\n");
  const { processes } = await f.metrics.read();
  expect(processes?.map(({ pid, cpuPercent }) => [pid, cpuPercent])).toEqual([
    [10, 150],
    [11, null],
    [12, null],
    [13, 50],
  ]);
});

test("callers share recent samples, and a long pause starts a new baseline", async () => {
  const f = setup({ ps: row(10, 1, 10, "0:00.00", "/usr/bin/a"), top: "10 5M" });
  const [first, second] = await Promise.all([f.metrics.read(), f.metrics.read()]);
  expect(second).toBe(first);
  expect(f.runs("ps")).toBe(2);
  f.clock.now += 500;
  expect(await f.metrics.read()).toBe(first);
  f.clock.now += 1500;
  await f.metrics.read();
  expect(f.runs("ps")).toBe(3);
  expect(f.runs("top")).toBe(1);
  f.clock.now += 60_000;
  await f.metrics.read();
  expect(f.runs("ps")).toBe(5);
  expect(f.runs("top")).toBe(2);
});

test("a failed command only costs its own metrics", async () => {
  const f = setup({
    ps: row(10, 1, 10, "0:00.00", "/usr/bin/a"),
    ioreg: '"Device Utilization %"=5',
  });
  const result = await f.metrics.read();
  expect(operations["system.metrics"].output.parse(result)).toEqual(result);
  expect(result).toMatchObject({
    gpu: { usagePercent: 5 },
    network: null,
    battery: null,
    memory: { compressedBytes: null, swapUsedBytes: null, pressure: null },
    // Without top's footprint, resident memory stands in.
    processes: [{ pid: 10, memoryBytes: 10 * 1024 }],
  });

  delete f.output["ps"];
  f.clock.now += 2000;
  expect((await f.metrics.read()).processes).toBeNull();
});

test("tasks own their agents' descendants and process groups", async () => {
  const f = setup(
    {
      ps: [
        row(100, 1, 100, "0:00.00", "/Applications/Bottleneck.app/Contents/MacOS/Bottleneck"),
        row(200, 100, 200, "0:00.00", "/usr/local/bin/claude"),
        row(201, 200, 201, "0:00.00", "/usr/local/bin/node"),
        row(202, 1, 200, "0:00.00", "/usr/local/bin/orphan"),
        row(203, 100, 100, "0:00.00", "/bin/zsh"),
      ].join("\n"),
    },
    [{ pid: 200, taskId }],
  );
  const { processes } = await f.metrics.read();
  expect(processes?.map((process) => [process.pid, process.taskId])).toEqual([
    [100, null],
    [200, taskId],
    [201, taskId],
    [202, taskId],
    [203, null],
  ]);
});

test("processes belong to the outermost app they run in or came from, and show no paths", async () => {
  const electron = "/Users/me/repo/Electron.app/Contents";
  const f = setup({
    ps: [
      row(100, 50, 100, "0:00.00", `${electron}/MacOS/Electron`),
      row(101, 100, 100, "0:00.00", `${electron}/Frameworks/Electron Helper.app/MacOS/Helper`),
      row(102, 100, 102, "0:00.00", "/bin/ps"),
      row(103, 100, 103, "0:00.00", "(netstat)"),
      row(50, 1, 50, "0:00.00", "/Applications/iTerm.app/Contents/MacOS/iTerm2"),
      row(51, 50, 51, "0:00.00", "-zsh"),
      row(60, 1, 60, "0:00.00", "/Applications/Web.app/Contents/Web Helper.app/MacOS/Tab"),
      row(70, 1, 70, "0:00.00", "/usr/libexec/logd"),
    ].join("\n"),
  });
  const { processes } = await f.metrics.read();
  expect(processes?.map(({ pid, name, app }) => [pid, name, app])).toEqual([
    [100, "Electron", "Bottleneck"],
    [101, "Helper", "Bottleneck"],
    [50, "iTerm2", "iTerm"],
    [51, "zsh", "iTerm"],
    [60, "Tab", "Web"],
    [70, "logd", null],
  ]);
  expect(JSON.stringify(processes)).not.toContain("/");
});

test("other platforms report totals without running macOS commands", async () => {
  const run = vi.fn(() => Promise.reject(new Error("missing")));
  const result = await createSystemMetrics({
    agentProcesses: () => [],
    run,
    wait: () => Promise.resolve(),
    platform: "linux",
  }).read();
  expect(run).not.toHaveBeenCalled();
  expect(result.memory.usedBytes).toBeGreaterThan(0);
  expect(result).toMatchObject({ processes: null, network: null, gpu: null, battery: null });
});
