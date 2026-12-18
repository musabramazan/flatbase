import { reactive } from "vue";
import type { CmsFolder } from "@shared/types";
import { apiFetch } from "@/lib/api";

interface FolderState {
  folders: CmsFolder[];
  loading: boolean;
  loaded: boolean;
}

const state = reactive<FolderState>({
  folders: [],
  loading: false,
  loaded: false,
});

export function useFolderStore() {
  async function fetchFolders(force = false): Promise<CmsFolder[]> {
    if (state.loaded && !force) return state.folders;
    state.loading = true;
    try {
      const res = await apiFetch<{ data: CmsFolder[] }>("/api/folders");
      state.folders = res.data;
      state.loaded = true;
      return state.folders;
    } finally {
      state.loading = false;
    }
  }

  async function createFolder(name: string): Promise<CmsFolder> {
    const res = await apiFetch<{ data: CmsFolder }>("/api/folders", {
      method: "POST",
      body: JSON.stringify({ name: name.trim() }),
    });
    state.folders = [...state.folders, res.data].sort((a, b) => a.name.localeCompare(b.name));
    state.loaded = true;
    return res.data;
  }

  async function deleteFolder(id: string): Promise<void> {
    await apiFetch(`/api/folders/${encodeURIComponent(id)}`, { method: "DELETE" });
    state.folders = state.folders.filter((f) => f.id !== id);
  }

  return {
    state,
    fetchFolders,
    createFolder,
    deleteFolder,
  };
}
