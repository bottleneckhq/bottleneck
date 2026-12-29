/**
 * Themes are plain data records. resolveTheme()
 * turns a record into CSS variables plus a few data-* switches on the root element, so no
 * theme needs its own CSS. Built-in themes, user edits, and mod themes would all share this
 * shape. A Zod schema for it in the contract is a later, reviewed change; until then the
 * record stays renderer-local and only the selected theme id is persisted.
 */

export type FontChoice = "system" | "inter" | "serif" | "mono";

export interface ThemeRecord {
  id: string;
  name: string;
  colors: {
    bg: string;
    surface: string;
    surface2: string;
    border: string;
    text: string;
    textDim: string;
    textFaint: string;
    accent: string;
    onAccent: string;
    terminal: string;
    terminalText: string;
  };
  status: {
    draft: string;
    queued: string;
    working: string;
    needsInput: string;
    pendingApproval: string;
    done: string;
  };
  background: { gradient: boolean; style: "corners" | "linear"; from: string; to: string };
  shape: { radius: number; pillButtons: boolean; borderStyle: "solid" | "dashed" };
  type: {
    font: FontChoice;
    headingFont: FontChoice;
    size: number;
    titleWeight: number;
    headingScale: number;
  };
  effects: { surfaceOpacity: number; blur: number; glow: boolean; highlight: boolean };
  components: {
    badge: "pill" | "bracket";
    primaryButton: "accent" | "inverted" | "gradient";
  };
}

/** Appearance settings live in an app-scoped setting, like the agent defaults. */
export const themeKey = "appearance.theme";
export const defaultThemeId = "bottleneck";

const fonts: Record<FontChoice, string> = {
  system: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  inter: "'Inter', -apple-system, BlinkMacSystemFont, sans-serif",
  serif: "'Iowan Old Style', Palatino, Georgia, serif",
  mono: "ui-monospace, 'SF Mono', Menlo, monospace",
};

type Overrides = {
  [Group in "background" | "shape" | "type" | "effects" | "components"]?: Partial<
    ThemeRecord[Group]
  >;
};

const base = {
  background: { gradient: false, style: "corners", from: "#2b1f5c", to: "#0f3a4a" },
  shape: { radius: 8, pillButtons: false, borderStyle: "solid" },
  type: { font: "system", headingFont: "system", size: 13, titleWeight: 600, headingScale: 1 },
  effects: { surfaceOpacity: 1, blur: 0, glow: false, highlight: false },
  components: { badge: "pill", primaryButton: "accent" },
} satisfies Omit<ThemeRecord, "id" | "name" | "colors" | "status">;

function theme(
  id: string,
  name: string,
  colors: ThemeRecord["colors"],
  status: ThemeRecord["status"],
  extra: Overrides = {},
): ThemeRecord {
  return {
    id,
    name,
    colors,
    status,
    background: { ...base.background, ...extra.background },
    shape: { ...base.shape, ...extra.shape },
    type: { ...base.type, ...extra.type },
    effects: { ...base.effects, ...extra.effects },
    components: { ...base.components, ...extra.components },
  };
}

export const builtinThemes: readonly ThemeRecord[] = [
  theme(
    "bottleneck",
    "Bottleneck",
    {
      bg: "#08080a",
      surface: "#0e0e11",
      surface2: "#141417",
      border: "#22262c",
      text: "#dedbd6",
      textDim: "#8d98a7",
      textFaint: "#5e6670",
      accent: "#ff5a1f",
      onAccent: "#120700",
      terminal: "#040405",
      terminalText: "#c9ced6",
    },
    {
      draft: "#5e6670",
      queued: "#8d98a7",
      working: "#ff5a1f",
      needsInput: "#f5c451",
      pendingApproval: "#a77bf3",
      done: "#3fb96a",
    },
    {
      shape: { radius: 0 },
      type: { font: "mono", headingFont: "mono", size: 12, titleWeight: 700 },
      components: { badge: "bracket" },
    },
  ),
  // Bottleneck's palette lifted off black, with softer text, borders, and status colors.
  // Sans-serif text at medium weight is easier to read than bold monospace.
  theme(
    "soft-dark",
    "Soft dark",
    {
      bg: "#111214",
      surface: "#151619",
      surface2: "#191b1f",
      border: "#23262b",
      text: "#d8dce2",
      textDim: "#8a93a0",
      textFaint: "#636b76",
      accent: "#ff5a1f",
      onAccent: "#120700",
      terminal: "#0c0d0f",
      terminalText: "#c3c8cf",
    },
    {
      draft: "#636b76",
      queued: "#868f9b",
      working: "#d9683a",
      needsInput: "#d6b35a",
      pendingApproval: "#9a82d6",
      done: "#4fa06e",
    },
    {
      shape: { radius: 0 },
      type: { titleWeight: 500 },
      components: { badge: "bracket" },
    },
  ),
  theme(
    "bottleneck-light",
    "Bottleneck Light",
    {
      bg: "#f7f8fa",
      surface: "#ffffff",
      surface2: "#eef1f4",
      border: "#dce2e9",
      text: "#141417",
      textDim: "#59616b",
      textFaint: "#8d98a7",
      accent: "#ff5a1f",
      onAccent: "#120700",
      terminal: "#f2f5f8",
      terminalText: "#22262c",
    },
    {
      draft: "#8d98a7",
      queued: "#5e6670",
      working: "#ff5a1f",
      needsInput: "#8a4b08",
      pendingApproval: "#8250df",
      done: "#1f9d55",
    },
    {
      shape: { radius: 0 },
      type: { font: "mono", headingFont: "mono", size: 12, titleWeight: 700 },
      components: { badge: "bracket" },
    },
  ),
  theme(
    "graphite",
    "Graphite",
    {
      bg: "#0f1115",
      surface: "#171a20",
      surface2: "#1e222a",
      border: "#2a2f3a",
      text: "#e6e9ef",
      textDim: "#9aa3b2",
      textFaint: "#6b7385",
      accent: "#5b8cff",
      onAccent: "#ffffff",
      terminal: "#07080a",
      terminalText: "#c9d1d9",
    },
    {
      draft: "#6b7280",
      queued: "#8a94a8",
      working: "#5b8cff",
      needsInput: "#e0a63c",
      pendingApproval: "#a77bf3",
      done: "#3fb96a",
    },
  ),
  theme(
    "black",
    "Pure black",
    {
      bg: "#000000",
      surface: "#000000",
      surface2: "#16181c",
      border: "#2f3336",
      text: "#e7e9ea",
      textDim: "#8b9095",
      textFaint: "#71767b",
      accent: "#1d9bf0",
      onAccent: "#ffffff",
      terminal: "#000000",
      terminalText: "#e7e9ea",
    },
    {
      draft: "#71767b",
      queued: "#a3a8ad",
      working: "#1d9bf0",
      needsInput: "#ffd400",
      pendingApproval: "#7856ff",
      done: "#00ba7c",
    },
    {
      shape: { radius: 16, pillButtons: true },
      type: { titleWeight: 700 },
      components: { primaryButton: "inverted" },
    },
  ),
  theme(
    "midnight",
    "Midnight",
    {
      bg: "#08090c",
      surface: "#0f1015",
      surface2: "#16171e",
      border: "#1d1e26",
      text: "#eceef3",
      textDim: "#8f93a3",
      textFaint: "#5d6070",
      accent: "#7170ff",
      onAccent: "#ffffff",
      terminal: "#050608",
      terminalText: "#c9cde0",
    },
    {
      draft: "#5d6070",
      queued: "#8f93a3",
      working: "#7170ff",
      needsInput: "#f2c94c",
      pendingApproval: "#c084fc",
      done: "#4cb782",
    },
    {
      shape: { radius: 6 },
      type: { font: "inter", headingFont: "inter", titleWeight: 500 },
      effects: { highlight: true },
      components: { primaryButton: "gradient" },
    },
  ),
  theme(
    "ember",
    "Ember",
    {
      bg: "#1a1816",
      surface: "#22201d",
      surface2: "#2b2824",
      border: "#3a352f",
      text: "#ece6dc",
      textDim: "#b0a796",
      textFaint: "#7f776a",
      accent: "#d97757",
      onAccent: "#1a1816",
      terminal: "#141210",
      terminalText: "#ddd3c2",
    },
    {
      draft: "#7f776a",
      queued: "#a89f8f",
      working: "#7fa7d9",
      needsInput: "#e5b25d",
      pendingApproval: "#c99ae0",
      done: "#8fbf7f",
    },
    { shape: { radius: 12 }, type: { headingFont: "serif", headingScale: 1.08 } },
  ),
  theme(
    "phosphor",
    "Phosphor",
    {
      bg: "#050806",
      surface: "#0a0f0b",
      surface2: "#0f1611",
      border: "#1e3324",
      text: "#c8f7d4",
      textDim: "#7fb08c",
      textFaint: "#4f7259",
      accent: "#39ff88",
      onAccent: "#031407",
      terminal: "#020402",
      terminalText: "#39ff88",
    },
    {
      draft: "#4f7259",
      queued: "#7fb08c",
      working: "#39ff88",
      needsInput: "#ffcc00",
      pendingApproval: "#00e5ff",
      done: "#5f9f70",
    },
    {
      shape: { radius: 0, borderStyle: "dashed" },
      type: { font: "mono", headingFont: "mono", size: 12, titleWeight: 700 },
      effects: { glow: true },
      components: { badge: "bracket" },
    },
  ),
  theme(
    "amber",
    "Amber",
    {
      bg: "#080605",
      surface: "#0f0b0a",
      surface2: "#16110f",
      border: "#33241e",
      text: "#f7d5c8",
      textDim: "#b08c7f",
      textFaint: "#72584f",
      accent: "#fe7442",
      onAccent: "#140803",
      terminal: "#040302",
      terminalText: "#fe7442",
    },
    {
      draft: "#72584f",
      queued: "#b08c7f",
      working: "#fe7442",
      needsInput: "#ffcc00",
      pendingApproval: "#00e5ff",
      done: "#9f705f",
    },
    {
      shape: { radius: 0, borderStyle: "dashed" },
      type: { font: "mono", headingFont: "mono", size: 12, titleWeight: 700 },
      effects: { glow: true },
      components: { badge: "bracket" },
    },
  ),
  // Ethan Schoonover's Solarized palette. `surface` and `border` are in-between shades, since
  // the palette has only two background tones per scheme.
  theme(
    "solarized",
    "Solarized",
    {
      bg: "#fdf6e3",
      surface: "#f6efdc",
      surface2: "#eee8d5",
      border: "#d9d2bf",
      text: "#586e75",
      textDim: "#657b83",
      textFaint: "#839496",
      accent: "#268bd2",
      onAccent: "#fdf6e3",
      terminal: "#fdf6e3",
      terminalText: "#657b83",
    },
    {
      draft: "#839496",
      queued: "#657b83",
      working: "#268bd2",
      // Solarized yellow and green, deepened so badge text stays readable on cream.
      needsInput: "#8a6800",
      pendingApproval: "#6c71c4",
      done: "#667500",
    },
    {
      shape: { radius: 0 },
      type: { font: "mono", headingFont: "mono", size: 12, titleWeight: 700 },
      components: { badge: "bracket" },
    },
  ),
  theme(
    "solarized-dark",
    "Solarized Dark",
    {
      bg: "#002b36",
      surface: "#04313c",
      surface2: "#073642",
      border: "#1a4853",
      text: "#93a1a1",
      textDim: "#839496",
      textFaint: "#657b83",
      accent: "#268bd2",
      onAccent: "#002b36",
      terminal: "#002b36",
      terminalText: "#839496",
    },
    {
      draft: "#657b83",
      queued: "#839496",
      working: "#268bd2",
      needsInput: "#b58900",
      pendingApproval: "#6c71c4",
      done: "#859900",
    },
    {
      shape: { radius: 0 },
      type: { font: "mono", headingFont: "mono", size: 12, titleWeight: 700 },
      components: { badge: "bracket" },
    },
  ),
  theme(
    "copper-dark",
    "Copper Dark",
    {
      bg: "#25211e",
      surface: "#2e2823",
      surface2: "#383029",
      border: "#534337",
      text: "#f1dfcf",
      textDim: "#d1bba6",
      textFaint: "#c0a994",
      accent: "#f09f78",
      onAccent: "#251811",
      terminal: "#1a1715",
      terminalText: "#ebd3be",
    },
    {
      draft: "#c6b09e",
      queued: "#dbbea7",
      working: "#9dc8bc",
      needsInput: "#f4c880",
      pendingApproval: "#e6adc9",
      done: "#bacc88",
    },
  ),
  theme(
    "copper-light",
    "Copper Light",
    {
      bg: "#f6edde",
      surface: "#fff8ed",
      surface2: "#efe0ce",
      border: "#decab4",
      text: "#382a22",
      textDim: "#584137",
      textFaint: "#6a5144",
      accent: "#943f27",
      onAccent: "#fff8ed",
      terminal: "#f9f0e3",
      terminalText: "#443025",
    },
    {
      draft: "#675144",
      queued: "#514037",
      working: "#286361",
      needsInput: "#794b13",
      pendingApproval: "#8b3b62",
      done: "#4b621e",
    },
  ),
  theme(
    "iris-dark",
    "Iris Dark",
    {
      bg: "#201d2d",
      surface: "#282438",
      surface2: "#302a42",
      border: "#4b4162",
      text: "#e2d8f1",
      textDim: "#c5b8da",
      textFaint: "#b3a5ce",
      accent: "#baa3f2",
      onAccent: "#21172f",
      terminal: "#191624",
      terminalText: "#d9cff0",
    },
    {
      draft: "#bcb0d7",
      queued: "#d3c6e8",
      working: "#a5bdf4",
      needsInput: "#ecc482",
      pendingApproval: "#eca9e0",
      done: "#a1d1b2",
    },
  ),
  theme(
    "iris-light",
    "Iris Light",
    {
      bg: "#eeeaf7",
      surface: "#f8f5fc",
      surface2: "#e4def1",
      border: "#cec3e3",
      text: "#342944",
      textDim: "#504261",
      textFaint: "#5e5072",
      accent: "#6241a0",
      onAccent: "#f8f5fc",
      terminal: "#f3eef9",
      terminalText: "#463365",
    },
    {
      draft: "#5d4d73",
      queued: "#493957",
      working: "#3d5594",
      needsInput: "#754c20",
      pendingApproval: "#823575",
      done: "#2b644a",
    },
  ),
  theme(
    "harbor-dark",
    "Harbor Dark",
    {
      bg: "#222a2f",
      surface: "#293339",
      surface2: "#323e45",
      border: "#485962",
      text: "#d6e1e5",
      textDim: "#b8c8d0",
      textFaint: "#a9bbc4",
      accent: "#7fc7dc",
      onAccent: "#17292f",
      terminal: "#1a2227",
      terminalText: "#c9dce3",
    },
    {
      draft: "#b6c7cf",
      queued: "#d0dbe0",
      working: "#91cbe6",
      needsInput: "#eac98a",
      pendingApproval: "#ddb6e3",
      done: "#9cd4b2",
    },
  ),
  theme(
    "harbor-light",
    "Harbor Light",
    {
      bg: "#f5f8f8",
      surface: "#fcfcfd",
      surface2: "#e8eef0",
      border: "#d0dce0",
      text: "#2d3d45",
      textDim: "#455762",
      textFaint: "#536772",
      accent: "#215f7a",
      onAccent: "#f7fbfd",
      terminal: "#eff5f6",
      terminalText: "#324750",
    },
    {
      draft: "#536771",
      queued: "#40515b",
      working: "#215f7a",
      needsInput: "#80551d",
      pendingApproval: "#73477d",
      done: "#27654f",
    },
  ),
  theme(
    "mono",
    "Mono",
    {
      bg: "#000000",
      surface: "#000000",
      surface2: "#0f0f10",
      border: "#2f3336",
      text: "#e7e9ea",
      textDim: "#8b9095",
      textFaint: "#5c6166",
      accent: "#ffffff",
      onAccent: "#000000",
      terminal: "#000000",
      terminalText: "#e7e9ea",
    },
    {
      draft: "#5c6166",
      queued: "#8b9095",
      working: "#ffffff",
      needsInput: "#ffd400",
      pendingApproval: "#a3a8ad",
      done: "#00ba7c",
    },
    {
      shape: { radius: 0 },
      type: { font: "mono", headingFont: "mono", size: 12, titleWeight: 700 },
      components: { badge: "bracket", primaryButton: "inverted" },
    },
  ),
  theme(
    "graphite-mono",
    "Graphite Mono",
    {
      bg: "#0f1115",
      surface: "#171a20",
      surface2: "#1e222a",
      border: "#2a2f3a",
      text: "#e6e9ef",
      textDim: "#9aa3b2",
      textFaint: "#6b7385",
      accent: "#5b8cff",
      onAccent: "#ffffff",
      terminal: "#07080a",
      terminalText: "#c9d1d9",
    },
    {
      draft: "#6b7280",
      queued: "#8a94a8",
      working: "#5b8cff",
      needsInput: "#e0a63c",
      pendingApproval: "#a77bf3",
      done: "#3fb96a",
    },
    {
      shape: { radius: 0 },
      type: { font: "mono", headingFont: "mono", size: 12, titleWeight: 700 },
      components: { badge: "bracket" },
    },
  ),
  theme(
    "glass",
    "Glass",
    {
      bg: "#0d0b16",
      surface: "#2a2545",
      surface2: "#3a3560",
      border: "#3b3658",
      text: "#f1effa",
      textDim: "#aaa6c2",
      textFaint: "#75718f",
      accent: "#8b7bff",
      onAccent: "#ffffff",
      terminal: "#08070e",
      terminalText: "#d9d5ee",
    },
    {
      draft: "#75718f",
      queued: "#aaa6c2",
      working: "#6ab0ff",
      needsInput: "#ffb454",
      pendingApproval: "#d08bff",
      done: "#5fd38d",
    },
    {
      background: { gradient: true },
      shape: { radius: 12 },
      effects: { surfaceOpacity: 0.35, blur: 24 },
    },
  ),
];

const mix = (color: string, percent: number, other = "transparent") =>
  `color-mix(in srgb, ${color} ${percent}%, ${other})`;

/** Light or dark is read from the background, so native controls and scrollbars follow it. */
function isLight(hex: string) {
  const [r = 0, g = 0, b = 0] = (hex.slice(1).match(/../g) ?? []).map((part) => parseInt(part, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 140;
}

export interface ResolvedTheme {
  vars: Record<`--${string}`, string>;
  flags: Record<`data-${string}`, string>;
}

/** Everything not in the record (hover colors, soft accent, shadows) is derived here. */
export function resolveTheme(theme: ThemeRecord): ResolvedTheme {
  const c = theme.colors;
  const opacity = Math.round(theme.effects.surfaceOpacity * 100);
  const panel = (color: string) => (opacity < 100 ? mix(color, opacity) : color);
  const background = !theme.background.gradient
    ? c.bg
    : theme.background.style === "linear"
      ? `linear-gradient(160deg, ${theme.background.from}, ${c.bg} 55%, ${theme.background.to})`
      : `radial-gradient(1200px 700px at 10% -10%, ${theme.background.from} 0%, transparent 60%), radial-gradient(900px 600px at 100% 110%, ${theme.background.to} 0%, transparent 60%), ${c.bg}`;
  const radiusSmall = Math.round(theme.shape.radius * 0.6);
  const light = isLight(c.bg);
  return {
    vars: {
      "--bg": c.bg,
      "--bg-image": background,
      "--surface": panel(c.surface),
      "--surface-2": panel(c.surface2),
      "--overlay": opacity < 100 ? mix(c.surface, 92, c.bg) : c.surface,
      "--hover": mix(c.surface2, 85, c.text),
      "--border": c.border,
      "--text": c.text,
      "--text-dim": c.textDim,
      "--text-faint": c.textFaint,
      "--accent": c.accent,
      "--accent-soft": mix(c.accent, 14),
      "--accent-hover": mix(c.accent, 85, c.text),
      "--text-on-accent": c.onAccent,
      "--terminal-bg": c.terminal,
      "--terminal-text": c.terminalText,
      "--status-draft": theme.status.draft,
      "--status-queued": theme.status.queued,
      "--status-working": theme.status.working,
      "--status-needs-input": theme.status.needsInput,
      "--status-pending-approval": theme.status.pendingApproval,
      "--status-done": theme.status.done,
      "--radius": `${theme.shape.radius}px`,
      "--radius-lg": `${Math.round(theme.shape.radius * 1.75)}px`,
      "--radius-sm": `${radiusSmall}px`,
      "--radius-control": theme.shape.pillButtons ? "999px" : `${radiusSmall}px`,
      "--border-style": theme.shape.borderStyle,
      "--font": fonts[theme.type.font],
      "--font-heading": fonts[theme.type.headingFont],
      "--font-size": `${theme.type.size}px`,
      "--title-weight": String(theme.type.titleWeight),
      "--heading-scale": String(theme.type.headingScale),
      "--mono": fonts.mono,
      "--blur": `${theme.effects.blur}px`,
      "--shadow": `0 24px 60px rgba(0, 0, 0, ${light ? 0.14 : 0.5})${theme.effects.glow ? `, 0 0 40px ${mix(c.accent, 10)}` : ""}`,
    },
    flags: {
      "data-scheme": light ? "light" : "dark",
      "data-badge": theme.components.badge,
      "data-button": theme.components.primaryButton,
      "data-glow": theme.effects.glow ? "on" : "off",
      "data-highlight": theme.effects.highlight ? "on" : "off",
      "data-blur": theme.effects.blur > 0 ? "on" : "off",
    },
  };
}

// Keep previously saved selections when an upstream palette is replaced.
const previousThemeIds = new Map([
  ["gruvbox-dark", "copper-dark"],
  ["gruvbox-light", "copper-light"],
  ["tokyonight-dark", "iris-dark"],
  ["tokyonight-light", "iris-light"],
  ["one-dark", "harbor-dark"],
  ["one-light", "harbor-light"],
]);

export function findTheme(id: string | null): ThemeRecord {
  const currentId = id === null ? null : (previousThemeIds.get(id) ?? id);
  return builtinThemes.find((item) => item.id === currentId) ?? (builtinThemes[0] as ThemeRecord);
}

/** Settings values are JSON; fall back to the default for missing or unknown themes. */
export function readThemeId(value: unknown): string {
  const id =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)["id"]
      : null;
  return typeof id === "string" ? findTheme(id).id : defaultThemeId;
}

export function applyTheme(theme: ThemeRecord, root: HTMLElement = document.documentElement) {
  const { vars, flags } = resolveTheme(theme);
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  for (const [name, value] of Object.entries(flags)) root.setAttribute(name, value);
  root.dataset["theme"] = theme.id;
}
