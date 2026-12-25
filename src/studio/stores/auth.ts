import { reactive, computed } from "vue";
import type { AuthSessionResponse, AuthStatusResponse, AuthUser } from "@shared/types";
import { apiFetch, configureApiClient } from "@/lib/api";
import { useThemeStore } from "@/stores/theme";

interface AuthState {
  initialized: boolean | null;
  projectName: string;
  user: AuthUser | null;
  accessToken: string | null;
  loading: boolean;
  checkedSession: boolean;
}

const state = reactive<AuthState>({
  initialized: null,
  projectName: "Flatbase",
  user: null,
  accessToken: null,
  loading: false,
  checkedSession: false,
});

async function refreshSession(): Promise<string | null> {
  try {
    const res = await apiFetch<AuthSessionResponse>("/api/auth/refresh", {
      method: "POST",
      skipAuthRefresh: true,
    });
    state.accessToken = res.access_token;
    state.user = res.user;
    return res.access_token;
  } catch {
    state.accessToken = null;
    state.user = null;
    return null;
  }
}

configureApiClient({
  getToken: () => state.accessToken,
  onRefresh: refreshSession,
});

export function useAuthStore() {
  const isAuthenticated = computed(() => Boolean(state.accessToken && state.user));

  async function checkStatus(): Promise<AuthStatusResponse> {
    const res = await apiFetch<AuthStatusResponse>("/api/auth/status", {
      skipAuthRefresh: true,
    });
    state.initialized = res.initialized;
    state.projectName = res.projectName;
    if (res.defaultTheme) {
      useThemeStore().setWorkspaceDefault(res.defaultTheme);
    }
    return res;
  }

  async function tryRestoreSession(): Promise<boolean> {
    if (state.checkedSession) {
      return Boolean(state.accessToken && state.user);
    }
    state.loading = true;
    try {
      await checkStatus();
      if (state.initialized) {
        const token = await refreshSession();
        return Boolean(token);
      }
      return false;
    } finally {
      state.checkedSession = true;
      state.loading = false;
    }
  }

  async function setup(payload: {
    email: string;
    password: string;
    first_name?: string;
    last_name?: string;
  }) {
    state.loading = true;
    try {
      const res = await apiFetch<AuthSessionResponse>("/api/auth/setup", {
        method: "POST",
        body: JSON.stringify(payload),
        skipAuthRefresh: true,
      });
      state.initialized = true;
      state.accessToken = res.access_token;
      state.user = res.user;
      state.checkedSession = true;
      return res.user;
    } finally {
      state.loading = false;
    }
  }

  async function login(payload: { email: string; password: string }) {
    state.loading = true;
    try {
      const res = await apiFetch<AuthSessionResponse>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify(payload),
        skipAuthRefresh: true,
      });
      state.accessToken = res.access_token;
      state.user = res.user;
      state.checkedSession = true;
      return res.user;
    } finally {
      state.loading = false;
    }
  }

  async function logout() {
    try {
      await apiFetch("/api/auth/logout", {
        method: "POST",
        skipAuthRefresh: true,
      });
    } finally {
      state.accessToken = null;
      state.user = null;
    }
  }

  async function generateApiToken(): Promise<string> {
    const res = await apiFetch<{ data: { token: string } }>("/api/auth/token", {
      method: "POST",
    });
    return res.data.token;
  }

  return {
    state,
    isAuthenticated,
    checkStatus,
    tryRestoreSession,
    setup,
    login,
    logout,
    generateApiToken,
  };
}
