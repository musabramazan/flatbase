import type { ApiErrorResponse } from "@shared/types";

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let tokenGetter: () => string | null = () => null;
let refreshHandler: (() => Promise<string | null>) | null = null;
let inflightRefresh: Promise<string | null> | null = null;

export function getAccessToken(): string | null {
  return tokenGetter();
}

export function configureApiClient(options: {
  getToken: () => string | null;
  onRefresh: () => Promise<string | null>;
}) {
  tokenGetter = options.getToken;
  refreshHandler = options.onRefresh;
}

async function runSingleFlightRefresh(): Promise<string | null> {
  if (!refreshHandler) return null;
  if (!inflightRefresh) {
    inflightRefresh = refreshHandler().finally(() => {
      inflightRefresh = null;
    });
  }
  return inflightRefresh;
}

function friendlyStatusMessage(status: number): string {
  if (status === 401) return "Authentication required. Please sign in again.";
  if (status === 403) return "You do not have permission to perform this action.";
  if (status === 404) return "The requested resource was not found.";
  if (status === 429) return "Too many requests. Please wait a moment and try again.";
  if (status === 502 || status === 503 || status === 504) {
    return "Flatbase API is temporarily unavailable. Check that the Worker is running and retry.";
  }
  if (status >= 500) {
    return "The server encountered an unexpected error. Please try again.";
  }
  return `Request failed with status ${status}.`;
}

async function safeFetch(input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new ApiError(
      0,
      "NETWORK_ERROR",
      "Unable to reach the Flatbase API. Check your connection or dev server and try again."
    );
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & { skipAuthRefresh?: boolean } = {}
): Promise<T> {
  const { skipAuthRefresh, ...init } = options;
  const headers = new Headers(init.headers);

  if (init.body && !headers.has("Content-Type") && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  const token = tokenGetter();
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  let response = await safeFetch(path, {
    ...init,
    headers,
    credentials: "include",
  });

  if (response.status === 401 && !skipAuthRefresh && refreshHandler) {
    const newToken = await runSingleFlightRefresh();
    if (newToken) {
      headers.set("Authorization", `Bearer ${newToken}`);
      response = await safeFetch(path, {
        ...init,
        headers,
        credentials: "include",
      });
    }
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const errBody = parsed as ApiErrorResponse | null;
    const first = errBody?.errors?.[0];
    throw new ApiError(
      response.status,
      first?.extensions?.code ?? (response.status >= 500 ? "SERVER_ERROR" : "API_ERROR"),
      first?.message ?? friendlyStatusMessage(response.status)
    );
  }

  return parsed as T;
}

export async function apiFetchText(path: string): Promise<string> {
  const headers = new Headers();
  const token = tokenGetter();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  let response = await safeFetch(path, { headers, credentials: "include" });
  if (response.status === 401 && refreshHandler) {
    const newToken = await runSingleFlightRefresh();
    if (newToken) {
      headers.set("Authorization", `Bearer ${newToken}`);
      response = await safeFetch(path, { headers, credentials: "include" });
    }
  }

  const text = await response.text();
  if (!response.ok) {
    let message: string | null = null;
    try {
      const parsed = JSON.parse(text) as ApiErrorResponse;
      message = parsed?.errors?.[0]?.message ?? null;
    } catch {
      // Avoid leaking raw HTML error pages (e.g. Vite/gateway overlays) into UI alerts
      const looksLikeHtml = /^\s*</.test(text);
      message = !looksLikeHtml && text.trim().length > 0 ? text.trim() : null;
    }
    throw new ApiError(
      response.status,
      response.status >= 500 ? "SERVER_ERROR" : "API_ERROR",
      message ?? friendlyStatusMessage(response.status)
    );
  }
  return text;
}

export type SandboxAuthMode = "session" | "public" | "token";

export interface RawApiResponse {
  ok: boolean;
  status: number;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  headers: Array<{ key: string; value: string }>;
  rawText: string;
  json: unknown | null;
}

export async function apiFetchRaw(
  path: string,
  options: RequestInit & { authMode?: SandboxAuthMode; customToken?: string } = {}
): Promise<RawApiResponse> {
  const { authMode = "session", customToken, ...init } = options;
  const headers = new Headers(init.headers);

  if (init.body && !headers.has("Content-Type") && !(init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  let credentials: RequestCredentials = "include";

  if (authMode === "public") {
    headers.delete("Authorization");
    credentials = "omit";
  } else if (authMode === "token") {
    credentials = "omit";
    const trimmed = customToken?.trim();
    if (trimmed) {
      headers.set("Authorization", `Bearer ${trimmed}`);
    } else {
      headers.delete("Authorization");
    }
  } else {
    const token = tokenGetter();
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
  }

  const startedAt = performance.now();
  let response = await fetch(path, {
    ...init,
    headers,
    credentials,
  });

  if (authMode === "session" && response.status === 401 && refreshHandler) {
    const newToken = await runSingleFlightRefresh();
    if (newToken) {
      headers.set("Authorization", `Bearer ${newToken}`);
      response = await fetch(path, {
        ...init,
        headers,
        credentials,
      });
    }
  }

  const rawText = await response.text();
  const durationMs = Math.max(1, Math.round(performance.now() - startedAt));
  const sizeBytes = new TextEncoder().encode(rawText).length;

  let json: unknown | null = null;
  if (rawText) {
    try {
      json = JSON.parse(rawText);
    } catch {
      json = null;
    }
  }

  const responseHeaders = Array.from(response.headers.entries())
    .map(([key, value]) => ({ key, value }))
    .sort((a, b) => a.key.localeCompare(b.key));

  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    durationMs,
    sizeBytes,
    headers: responseHeaders,
    rawText,
    json,
  };
}
