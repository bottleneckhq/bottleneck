/** Parsers for the output of macOS system commands, run with LC_ALL=C. */

export interface ProcessRow {
  pid: number;
  parentPid: number;
  groupId: number;
  residentBytes: number;
  cpuSeconds: number;
  /** The executable's path, or a bare name for some processes. */
  command: string;
}

/** A `[[dd-]hh:]mm:ss.cc` duration. macOS lets minutes pass 60 instead of adding hours. */
function seconds(time: string): number {
  const [clock = "", days = "0"] = time.split("-").reverse();
  return clock.split(":").reduce((total, part) => total * 60 + Number(part), 0) + +days * 86_400;
}

/** `ps -axo pid=,ppid=,pgid=,rss=,time=,comm=`. Exited processes awaiting their parent are left out. */
export function parseProcesses(output: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d:.-]+)\s+(\S.*?)\s*$/.exec(line);
    if (!match || match[6] === "<defunct>") continue;
    const cpuSeconds = seconds(match[5]!);
    if (!Number.isFinite(cpuSeconds)) continue;
    rows.push({
      pid: Number(match[1]),
      parentPid: Number(match[2]),
      groupId: Number(match[3]),
      residentBytes: Number(match[4]) * 1024,
      cpuSeconds,
      command: match[6]!,
    });
  }
  return rows;
}

const units: Record<string, number> = { B: 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };

/** Bytes by PID from `top -l 1 -stats pid,mem`. */
export function parseFootprints(output: string): Map<number, number> {
  const footprints = new Map<number, number>();
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)[*+-]?\s+([\d.]+)([BKMGT])[+-]?\s*$/.exec(line);
    if (match) footprints.set(Number(match[1]), Math.round(+match[2]! * units[match[3]!]!));
  }
  return footprints;
}

/** Memory as Activity Monitor counts it: app memory, wired memory, and the compressor. */
export function parseVmStat(output: string): { usedBytes: number; compressedBytes: number } | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(output)?.[1]);
  const pages = (name: string) =>
    Number(new RegExp(`^${name}:\\s+(\\d+)\\.`, "m").exec(output)?.[1]);
  const compressed = pages("Pages occupied by compressor");
  const used =
    pages("Anonymous pages") - pages("Pages purgeable") + pages("Pages wired down") + compressed;
  const usedBytes = used * pageSize;
  return Number.isFinite(usedBytes)
    ? { usedBytes: Math.max(0, usedBytes), compressedBytes: compressed * pageSize }
    : null;
}

/** `sysctl vm.swapusage kern.memorystatus_vm_pressure_level` */
export function parseSysctl(output: string) {
  const swap = /vm\.swapusage:.*?used = ([\d.]+)([BKMGT])/.exec(output);
  const level = /kern\.memorystatus_vm_pressure_level: (\d+)/.exec(output)?.[1];
  const levels: Record<string, "normal" | "warning" | "critical"> = {
    "1": "normal",
    "2": "warning",
    "4": "critical",
  };
  return {
    swapUsedBytes: swap ? Math.round(+swap[1]! * units[swap[2]!]!) : null,
    pressure: (level && levels[level]) || null,
  };
}

export type NetworkCounters = Map<string, { received: number; sent: number }>;

/**
 * Byte counters by interface from `netstat -ibn`. Only physical `en` interfaces count, since
 * VPN tunnels and bridges pass the same traffic through one of them.
 */
export function parseNetwork(output: string): NetworkCounters {
  const counters: NetworkCounters = new Map();
  for (const line of output.split("\n")) {
    if (!/^en\d+\*?\s+\d+\s+<Link#/.test(line)) continue;
    const fields = line.trim().split(/\s+/);
    // From the end, since the address column can be blank.
    const received = Number(fields.at(-5));
    const sent = Number(fields.at(-2));
    if (Number.isFinite(received) && Number.isFinite(sent))
      counters.set(fields[0]!.replace("*", ""), { received, sent });
  }
  return counters;
}

/** The busiest GPU's use from `ioreg -c IOAccelerator`. */
export function parseGpu(output: string): number | null {
  const values = [...output.matchAll(/"Device Utilization %"=(\d+)/g)].map((match) => +match[1]!);
  return values.length ? Math.min(100, Math.max(...values)) : null;
}

/** `pmset -g batt`, which lists no battery on a desktop Mac. */
export function parseBattery(output: string): { percent: number; charging: boolean } | null {
  const match = /InternalBattery.*?(\d+)%;\s*([^;]+);/.exec(output);
  return match
    ? {
        percent: Math.min(100, Number(match[1])),
        charging: /^(charging|finishing charge)/.test(match[2]!),
      }
    : null;
}
