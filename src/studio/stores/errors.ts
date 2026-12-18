import { reactive } from "vue";
import { ApiError } from "@/lib/api";

export type ErrorSeverity = "error" | "warning";

export interface StudioErrorEntry {
  id: string;
  title: string;
  message: string;
  code?: string;
  status?: number;
  detail?: string;
  severity: ErrorSeverity;
  timestamp: number;
  sticky?: boolean;
}

interface ErrorStoreState {
  fatal: StudioErrorEntry | null;
  toasts: StudioErrorEntry[];
}

const MAX_TOASTS = 4;
const DEFAULT_TOAST_MS = 7000;

const state = reactive<ErrorStoreState>({
  fatal: null,
  toasts: [],
});

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizeError(
  err: unknown,
  fallbackTitle = "Something went wrong"
): Omit<StudioErrorEntry, "id" | "timestamp"> {
  if (err instanceof ApiError) {
    const title =
      err.status === 0
        ? "Connection error"
        : err.status === 401
          ? "Authentication required"
          : err.status === 403
            ? "Access denied"
            : err.status === 429
              ? "Rate limit exceeded"
              : err.status >= 500
                ? "Server error"
                : fallbackTitle;

    return {
      title,
      message: err.message,
      code: err.code,
      status: err.status || undefined,
      severity: err.status >= 400 && err.status < 500 && err.status !== 403 ? "warning" : "error",
    };
  }

  if (err instanceof Error) {
    return {
      title: fallbackTitle,
      message: err.message || "An unexpected error occurred.",
      code: err.name !== "Error" ? err.name : undefined,
      detail: err.stack,
      severity: "error",
    };
  }

  if (typeof err === "string" && err.trim().length > 0) {
    return {
      title: fallbackTitle,
      message: err.trim(),
      severity: "error",
    };
  }

  return {
    title: fallbackTitle,
    message: "An unexpected error occurred.",
    severity: "error",
  };
}

export function useErrorStore() {
  function dismissToast(id: string) {
    const timer = timers.get(id);
    if (timer) {
      clearTimeout(timer);
      timers.delete(id);
    }
    const idx = state.toasts.findIndex((t) => t.id === id);
    if (idx !== -1) {
      state.toasts.splice(idx, 1);
    }
  }

  function pushError(
    err: unknown,
    opts?: {
      title?: string;
      code?: string;
      detail?: string;
      sticky?: boolean;
      severity?: ErrorSeverity;
    }
  ): string {
    const normalized = normalizeError(err, opts?.title);
    const title = opts?.title ?? normalized.title;
    const message = normalized.message;
    const code = opts?.code ?? normalized.code;
    const detail = opts?.detail ?? normalized.detail;
    const severity = opts?.severity ?? normalized.severity;
    const sticky = opts?.sticky ?? false;

    // Deduplicate identical active toast messages
    const existing = state.toasts.find((t) => t.title === title && t.message === message);
    if (existing) {
      existing.timestamp = Date.now();
      return existing.id;
    }

    const entry: StudioErrorEntry = {
      id: makeId(),
      title,
      message,
      code,
      status: normalized.status,
      detail,
      severity,
      timestamp: Date.now(),
      sticky,
    };

    state.toasts.push(entry);
    while (state.toasts.length > MAX_TOASTS) {
      const oldest = state.toasts[0];
      if (oldest) dismissToast(oldest.id);
    }

    if (!sticky) {
      const timer = setTimeout(() => dismissToast(entry.id), DEFAULT_TOAST_MS);
      timers.set(entry.id, timer);
    }

    return entry.id;
  }

  function setFatalError(err: unknown, opts?: { title?: string; detail?: string }) {
    const normalized = normalizeError(err, opts?.title ?? "Studio encountered an error");
    state.fatal = {
      id: makeId(),
      title: opts?.title ?? normalized.title,
      message: normalized.message,
      code: normalized.code,
      status: normalized.status,
      detail: opts?.detail ?? normalized.detail,
      severity: "error",
      timestamp: Date.now(),
      sticky: true,
    };
  }

  function clearFatalError() {
    state.fatal = null;
  }

  function clearAll() {
    state.fatal = null;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    state.toasts.splice(0, state.toasts.length);
  }

  return {
    state,
    pushError,
    dismissToast,
    setFatalError,
    clearFatalError,
    clearAll,
  };
}
