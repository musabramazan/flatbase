import { computed, ref, watch } from "vue";
import type { StudioThemeId, StudioThemePreference } from "@shared/types";

export interface ThemeMeta {
  id: StudioThemeId;
  label: string;
  description: string;
  mode: "light" | "dark";
  swatches: {
    ground: string;
    surface: string;
    border: string;
    ink: string;
    accent: string;
  };
}

export const STUDIO_THEMES: ThemeMeta[] = [
  {
    id: "paper",
    label: "Paper",
    description: "Crisp Swiss paper light with surgical red accent",
    mode: "light",
    swatches: {
      ground: "#eeedf7",
      surface: "#ffffff",
      border: "#e8e7f1",
      ink: "#1a1b22",
      accent: "#d71921",
    },
  },
  {
    id: "mist",
    label: "Mist",
    description: "Cool slate light with cobalt accent",
    mode: "light",
    swatches: {
      ground: "#eef2f6",
      surface: "#ffffff",
      border: "#dce2ea",
      ink: "#0f172a",
      accent: "#4f46e5",
    },
  },
  {
    id: "obsidian",
    label: "Obsidian",
    description: "Industrial graphite dark with surgical crimson",
    mode: "dark",
    swatches: {
      ground: "#0d0e15",
      surface: "#12131a",
      border: "#1e1f26",
      ink: "#e3e1ec",
      accent: "#d71921",
    },
  },
  {
    id: "midnight",
    label: "Midnight",
    description: "Deep navy canvas with edge sky blue",
    mode: "dark",
    swatches: {
      ground: "#0b101b",
      surface: "#111827",
      border: "#1f2d42",
      ink: "#f1f5f9",
      accent: "#38bdf8",
    },
  },
  {
    id: "moss",
    label: "Moss",
    description: "Forest dark with emerald highlights",
    mode: "dark",
    swatches: {
      ground: "#0c1411",
      surface: "#121c18",
      border: "#22332c",
      ink: "#ecfdf5",
      accent: "#10b981",
    },
  },
];

export const THEME_PREFERENCES: Array<{
  id: StudioThemePreference;
  label: string;
  description: string;
}> = [
  { id: "system", label: "System", description: "Follow OS light or dark preference" },
  ...STUDIO_THEMES.map((t) => ({ id: t.id, label: t.label, description: t.description })),
];

const USER_THEME_KEY = "flatbase:theme";
const WORKSPACE_THEME_KEY = "flatbase:workspace-theme";
const VALID_PREFS = new Set<StudioThemePreference>([
  "system",
  "paper",
  "mist",
  "obsidian",
  "midnight",
  "moss",
]);

function normalizePreference(raw: unknown): StudioThemePreference | null {
  if (typeof raw !== "string") return null;
  return VALID_PREFS.has(raw as StudioThemePreference) ? (raw as StudioThemePreference) : null;
}

const userPreference = ref<StudioThemePreference | null>(null);
const workspaceDefault = ref<StudioThemePreference>("paper");
const systemDark = ref(false);
let initialized = false;

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null) {
  try {
    if (typeof localStorage === "undefined") return;
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore storage quota / sandbox restrictions
  }
}

const effectivePreference = computed<StudioThemePreference>(
  () => userPreference.value ?? workspaceDefault.value
);

const resolvedTheme = computed<StudioThemeId>(() => {
  const pref = effectivePreference.value;
  if (pref === "system") {
    return systemDark.value ? "obsidian" : "paper";
  }
  return pref;
});

const isDark = computed(() => {
  const meta = STUDIO_THEMES.find((t) => t.id === resolvedTheme.value);
  return meta?.mode === "dark";
});

function applyThemeToDom(themeId: StudioThemeId) {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = themeId;
  }
}

watch(
  resolvedTheme,
  (next) => {
    applyThemeToDom(next);
  },
  { immediate: false }
);

export function useThemeStore() {
  function initTheme() {
    if (!initialized) {
      initialized = true;
      userPreference.value = normalizePreference(readStorage(USER_THEME_KEY));
      workspaceDefault.value = normalizePreference(readStorage(WORKSPACE_THEME_KEY)) ?? "paper";

      if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
        const media = window.matchMedia("(prefers-color-scheme: dark)");
        systemDark.value = media.matches;
        const onChange = (event: MediaQueryListEvent) => {
          systemDark.value = event.matches;
        };
        media.addEventListener("change", onChange);
      }
    }
    applyThemeToDom(resolvedTheme.value);
  }

  function setUserTheme(pref: StudioThemePreference | null) {
    userPreference.value = pref;
    writeStorage(USER_THEME_KEY, pref);
    applyThemeToDom(resolvedTheme.value);
  }

  function setWorkspaceDefault(pref: StudioThemePreference) {
    const valid = normalizePreference(pref) ?? "paper";
    workspaceDefault.value = valid;
    writeStorage(WORKSPACE_THEME_KEY, valid);
    applyThemeToDom(resolvedTheme.value);
  }

  return {
    userPreference,
    workspaceDefault,
    systemDark,
    effectivePreference,
    resolvedTheme,
    isDark,
    initTheme,
    setUserTheme,
    setWorkspaceDefault,
  };
}
