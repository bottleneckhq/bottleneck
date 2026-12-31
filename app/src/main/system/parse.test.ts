import { expect, test } from "vitest";

import {
  parseBattery,
  parseFootprints,
  parseGpu,
  parseNetwork,
  parseProcesses,
  parseSysctl,
  parseVmStat,
} from "./parse.js";

test("processes keep names with spaces and skip exited or malformed lines", () => {
  const output = `    1     0     1  17584 104:32.51 /sbin/launchd
16174  3215  3215  57472   0:36.03 /Applications/My App.app/Contents/MacOS/My App (Renderer)
   40     1    40      0   0:00.00 <defunct>
not a process
   41     1    41     10 1-02:00:01.50 -zsh
`;
  expect(parseProcesses(output)).toEqual([
    {
      pid: 1,
      parentPid: 0,
      groupId: 1,
      residentBytes: 17584 * 1024,
      cpuSeconds: 104 * 60 + 32.51,
      command: "/sbin/launchd",
    },
    expect.objectContaining({
      pid: 16174,
      command: "/Applications/My App.app/Contents/MacOS/My App (Renderer)",
    }),
    expect.objectContaining({ pid: 41, cpuSeconds: 86_400 + 7200 + 1.5, command: "-zsh" }),
  ]);
});

test("memory footprints come from top's table, not its header", () => {
  const output = `Processes: 543 total, 3 running
PhysMem: 17G used (3818M wired, 6522M compressor), 280M unused.

PID    MEM
99821  78M
85     7522K+
3      1.5G
`;
  expect([...parseFootprints(output)]).toEqual([
    [99821, 78 * 1024 ** 2],
    [85, 7522 * 1024],
    [3, 1.5 * 1024 ** 3],
  ]);
});

test("used memory counts app, wired, and compressed pages", () => {
  const output = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               31015.
Pages wired down:                           200.
Pages purgeable:                             50.
Anonymous pages:                            300.
Pages stored in compressor:             2210210.
Pages occupied by compressor:               100.
`;
  expect(parseVmStat(output)).toEqual({ usedBytes: 550 * 16384, compressedBytes: 100 * 16384 });
  expect(parseVmStat("")).toBeNull();
});

test("swap and memory pressure are each null when missing", () => {
  expect(
    parseSysctl(`vm.swapusage: total = 12288.00M  used = 11408.50M  free = 879.50M  (encrypted)
kern.memorystatus_vm_pressure_level: 2`),
  ).toEqual({ swapUsedBytes: 11408.5 * 1024 ** 2, pressure: "warning" });
  expect(parseSysctl("")).toEqual({ swapUsedBytes: null, pressure: null });
});

test("network counts each physical interface once, with or without an address", () => {
  const output = `Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll
lo0        16384 <Link#1>                       9889292     0 15598460685  9889292     0 15598460685     0
en0        1500  <Link#13>   60:3e:5f:4f:36:37 142304632     0 1000 43208885     0 200     0
en0        1500  192.168.0     192.168.0.153   142304632     - 1000 43208885     - 200     -
en7*       1500  <Link#14>                             1     0 30        1     0 40     0
utun1      1380  <Link#17>                            0     0          0    16066     0    3136905     0
`;
  expect([...parseNetwork(output)]).toEqual([
    ["en0", { received: 1000, sent: 200 }],
    ["en7", { received: 30, sent: 40 }],
  ]);
});

test("GPU and battery are null on computers without them", () => {
  expect(parseGpu('{"Device Utilization %"=12,"x"=1}\n{"Device Utilization %"=32}')).toBe(32);
  expect(parseGpu("")).toBeNull();
  const battery = (state: string) =>
    parseBattery(` -InternalBattery-0 (id=6357091)\t81%; ${state}; 1:10 remaining present: true`);
  expect(battery("charging")).toEqual({ percent: 81, charging: true });
  expect(battery("discharging")).toEqual({ percent: 81, charging: false });
  expect(battery("charged")).toEqual({ percent: 81, charging: false });
  expect(parseBattery("Now drawing from 'AC Power'")).toBeNull();
});
