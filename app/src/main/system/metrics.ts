import { execFile } from "node:child_process";
import { statfs } from "node:fs/promises";
import { cpus, freemem, homedir, loadavg, totalmem, uptime } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

import type { operations } from "#api";
import type { z } from "zod";

import {
  parseBattery,
  parseFootprints,
  parseGpu,
  parseNetwork,
  parseProcesses,
  parseSysctl,
  parseVmStat,
  type NetworkCounters,
  type ProcessRow,
} from "./parse.js";

export type Metrics = z.infer<(typeof operations)["system.metrics"]["output"]>;
type Process = NonNullable<Metrics["processes"]>[number];

export interface AgentProcess {
  pid: number;
  taskId: string;
}

/** Calls this close together share a sample, so several panes cost the same as one. */
const shareFor = 1_000;
/** Rates measured from an older sample would describe the past rather than now. */
const baselineFor = 30_000;
const baselineDelay = 500;
/** `top` uses most of a second of CPU time, so memory by process updates less often. */
const footprintsFor = 15_000;
const batteryFor = 30_000;

const ps = "/bin/ps";
const top = "/usr/bin/top";
const netstat = "/usr/sbin/netstat";
const vmStat = "/usr/bin/vm_stat";
const sysctl = "/usr/sbin/sysctl";
const ioreg = "/usr/sbin/ioreg";
const pmset = "/usr/bin/pmset";
/** Named without the path, as ps shows a command that is only starting: `(netstat)`. */
const helpers = new Set(
  [ps, top, netstat, vmStat, sysctl, ioreg, pmset].map((path) => processName(path)),
);

type Run = (file: string, args: string[]) => Promise<string>;

const runCommand: Run = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { env: { LC_ALL: "C" }, timeout: 5_000, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

type CoreTimes = { busy: number; total: number }[];

function readCores(): CoreTimes {
  return cpus().map(({ times }) => {
    const total = times.user + times.nice + times.sys + times.irq + times.idle;
    return { busy: total - times.idle, total };
  });
}

/** What rates are measured from. */
interface Counters {
  at: number;
  cores: CoreTimes;
  network: NetworkCounters | null;
  processes: ProcessRow[] | null;
}

function percent(busy: number, total: number): number {
  return total > 0 ? Math.min(100, Math.max(0, (busy / total) * 100)) : 0;
}

export function cpuUsage(before: CoreTimes, after: CoreTimes) {
  const cores = after.map(({ busy, total }, index) => ({
    busy: busy - (before[index]?.busy ?? 0),
    total: total - (before[index]?.total ?? 0),
  }));
  const sum = (key: "busy" | "total") => cores.reduce((all, core) => all + core[key], 0);
  return {
    usagePercent: percent(sum("busy"), sum("total")),
    cores: cores.map(({ busy, total }) => percent(busy, total)),
  };
}

function networkRate(before: Counters, after: Counters): Metrics["network"] {
  if (!before.network || !after.network || after.at <= before.at) return null;
  let received = 0;
  let sent = 0;
  for (const [name, now] of after.network) {
    const then = before.network.get(name);
    if (!then) continue;
    // Counters restart when an interface does.
    received += Math.max(0, now.received - then.received);
    sent += Math.max(0, now.sent - then.sent);
  }
  const elapsed = (after.at - before.at) / 1000;
  return { receivedPerSecond: received / elapsed, sentPerSecond: sent / elapsed };
}

/** The outermost app bundle in a path, so a browser's helpers count toward the browser. */
function bundleName(command: string): string | null {
  return /^\/(?:.*?\/)?([^/]+)\.app\//.exec(command)?.[1] ?? null;
}

/** The program's name. Login shells start with a dash. Never the path, which can be private. */
function processName(command: string): string {
  const name = command.slice(command.lastIndexOf("/") + 1).replace(/^-/, "");
  return (name || "Unknown").slice(0, 200);
}

/** Names each process's app and task, looking through its ancestors for ones without their own. */
export function describeProcesses(options: {
  before: Counters;
  after: Counters;
  footprints: Map<number, number>;
  agents: AgentProcess[];
  /** Bottleneck's own process, whose bundle is named Electron in development. */
  self: number;
}): Process[] | null {
  const { before, after, footprints, self } = options;
  if (!after.processes) return null;
  const rows = new Map(after.processes.map((row) => [row.pid, row]));
  const previous = before.processes && new Map(before.processes.map((row) => [row.pid, row]));
  const agents = new Map(options.agents.map(({ pid, taskId }) => [pid, taskId]));
  const selfCommand = rows.get(self)?.command;
  const selfBundle = selfCommand ? bundleName(selfCommand) : null;
  const elapsed = (after.at - before.at) / 1000;

  /** The process, then its parent, and so on, up to but not including launchd. */
  function lineage(row: ProcessRow): ProcessRow[] {
    const chain: ProcessRow[] = [];
    let next: ProcessRow | undefined = row;
    while (next && next.pid > 1 && !chain.includes(next)) {
      chain.push(next);
      next = rows.get(next.parentPid);
    }
    return chain.length ? chain : [row];
  }
  function appOf(chain: ProcessRow[]): string | null {
    const own = chain.findIndex(({ pid }) => pid === self);
    for (const [index, { pid, command }] of chain.entries()) {
      if (pid === self) return "Bottleneck";
      const bundle = bundleName(command);
      if (bundle && !(index < own && bundle === selfBundle)) return bundle;
    }
    return null;
  }
  function taskOf(chain: ProcessRow[]): string | null {
    // Agents lead their own process group, which keeps children whose parent has exited.
    for (const { pid, groupId } of chain) {
      const taskId = agents.get(pid) ?? agents.get(groupId);
      if (taskId) return taskId;
    }
    return null;
  }
  function cpuOf(row: ProcessRow): number | null {
    if (!previous || elapsed <= 0) return null;
    const then = previous.get(row.pid);
    // Another program under the same PID, so there is nothing to compare with.
    if (then && then.command !== row.command) return null;
    // One that wasn't there has spent all its time since.
    const spent = row.cpuSeconds - (then?.cpuSeconds ?? 0);
    return spent < 0 ? null : (spent / elapsed) * 100;
  }

  return (
    after.processes
      // The commands this sample is running would come and go with every update.
      .filter(
        ({ parentPid, command }) =>
          parentPid !== self || !helpers.has(processName(command).replace(/^\((.*)\)$/, "$1")),
      )
      .map((row) => {
        const chain = lineage(row);
        return {
          pid: row.pid,
          parentPid: row.parentPid,
          name: processName(row.command),
          app: appOf(chain),
          cpuPercent: cpuOf(row),
          memoryBytes: footprints.get(row.pid) ?? row.residentBytes,
          taskId: taskOf(chain),
        };
      })
  );
}

/** Keeps a value for a while. A failed read gives null, and is tried again after the same time. */
function cached<T>(read: () => Promise<T>, keepFor: number, now: () => number) {
  let value: T | null = null;
  let readAt = -Infinity;
  let reading: Promise<void> | undefined;
  return {
    /** With `wait` false, a value past its time is returned while a new one is read. */
    async get(wait: boolean): Promise<T | null> {
      if (!reading && now() - readAt >= keepFor) {
        readAt = now();
        reading = read()
          .then(
            (next) => void (value = next),
            () => void (value = null),
          )
          .finally(() => (reading = undefined));
      }
      if (reading && (wait || value === null)) await reading;
      return value;
    },
  };
}

export interface SystemMetrics {
  read: () => Promise<Metrics>;
}

/** Reads this computer's performance when asked. Nothing runs between calls. */
export function createSystemMetrics({
  agentProcesses,
  run = runCommand,
  now = Date.now,
  wait = (ms) => delay(ms),
  platform = process.platform,
  self = process.pid,
}: {
  agentProcesses: () => AgentProcess[];
  run?: Run;
  now?: () => number;
  wait?: (ms: number) => Promise<unknown>;
  platform?: NodeJS.Platform;
  self?: number;
}): SystemMetrics {
  const mac = platform === "darwin";
  /** One command failing, or not existing on this platform, only costs the metrics it gives. */
  async function parsed<T>(file: string, args: string[], parse: (output: string) => T) {
    if (!mac) return null;
    return run(file, args).then(parse, () => null);
  }

  async function count(): Promise<Counters> {
    const [processes, network] = await Promise.all([
      parsed(ps, ["-axo", "pid=,ppid=,pgid=,rss=,time=,comm="], parseProcesses),
      parsed(netstat, ["-ibn"], parseNetwork),
    ]);
    return {
      at: now(),
      cores: readCores(),
      network,
      processes: processes?.length ? processes : null,
    };
  }

  const footprints = cached(
    async () => (mac ? parseFootprints(await run(top, ["-l", "1", "-stats", "pid,mem"])) : null),
    footprintsFor,
    now,
  );
  const battery = cached(
    async () => (mac ? parseBattery(await run(pmset, ["-g", "batt"])) : null),
    batteryFor,
    now,
  );

  let last: Counters | undefined;
  let latest: Metrics | undefined;
  let pending: Promise<Metrics> | undefined;

  async function sample(): Promise<Metrics> {
    let before = last;
    if (!before || now() - before.at > baselineFor || now() < before.at) {
      before = await count();
      await wait(baselineDelay);
    }
    const [after, memory, system, gpu, disk, memoryByProcess, power] = await Promise.all([
      count(),
      parsed(vmStat, [], parseVmStat),
      parsed(sysctl, ["vm.swapusage", "kern.memorystatus_vm_pressure_level"], parseSysctl),
      parsed(ioreg, ["-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"], parseGpu),
      statfs(homedir()).catch(() => null),
      footprints.get(false),
      battery.get(false),
    ]);
    last = after;
    const totalBytes = totalmem();
    return {
      checkedAt: after.at,
      uptimeSeconds: uptime(),
      cpu: {
        model: cpus()[0]?.model.trim() ?? "",
        ...cpuUsage(before.cores, after.cores),
        loadAverage: loadavg(),
      },
      memory: {
        totalBytes,
        usedBytes: Math.min(totalBytes, memory?.usedBytes ?? totalBytes - freemem()),
        compressedBytes: memory?.compressedBytes ?? null,
        swapUsedBytes: system?.swapUsedBytes ?? null,
        pressure: system?.pressure ?? null,
      },
      gpu: gpu === null ? null : { usagePercent: gpu },
      network: networkRate(before, after),
      disk: disk && {
        totalBytes: disk.blocks * disk.bsize,
        freeBytes: disk.bavail * disk.bsize,
      },
      battery: power,
      processes: describeProcesses({
        before,
        after,
        footprints: memoryByProcess ?? new Map(),
        agents: agentProcesses(),
        self,
      }),
    };
  }

  return {
    read() {
      const age = latest ? now() - latest.checkedAt : Infinity;
      if (latest && age >= 0 && age < shareFor) return Promise.resolve(latest);
      pending ??= sample()
        .then((metrics) => (latest = metrics))
        .finally(() => (pending = undefined));
      return pending;
    },
  };
}
