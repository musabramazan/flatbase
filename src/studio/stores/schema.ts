import { reactive, computed } from "vue";
import type { CollectionSchema, SchemaSnapshot } from "@shared/types";
import { apiFetch } from "@/lib/api";

interface SchemaState {
  snapshot: SchemaSnapshot | null;
  collections: CollectionSchema[];
  systemCollections: CollectionSchema[];
  loading: boolean;
  error: string | null;
}

const state = reactive<SchemaState>({
  snapshot: null,
  collections: [],
  systemCollections: [],
  loading: false,
  error: null,
});

export function useSchemaStore() {
  const userCollections = computed(() => state.collections.filter((c) => !c.isSystem));

  async function fetchSchema(forceRefresh = false) {
    state.loading = true;
    state.error = null;
    try {
      const refreshParam = forceRefresh ? "&refresh=1" : "";
      const [schemaRes, allCollectionsRes] = await Promise.all([
        apiFetch<{ data: SchemaSnapshot }>(
          `/api/schema${forceRefresh ? "?refresh=1" : ""}`
        ),
        apiFetch<{ data: CollectionSchema[] }>(
          `/api/collections?counts=1&include_system=1${refreshParam}`
        ),
      ]);

      state.snapshot = schemaRes.data;
      state.collections = allCollectionsRes.data.filter((c) => !c.isSystem);
      state.systemCollections = allCollectionsRes.data.filter((c) => c.isSystem);
    } catch (err) {
      state.error = err instanceof Error ? err.message : "Failed to load schema";
      throw err;
    } finally {
      state.loading = false;
    }
  }

  function getCollection(name: string): CollectionSchema | undefined {
    return (
      state.collections.find((c) => c.collection === name) ??
      state.systemCollections.find((c) => c.collection === name) ??
      state.snapshot?.collections[name]
    );
  }

  function reset() {
    state.snapshot = null;
    state.collections = [];
    state.systemCollections = [];
    state.error = null;
  }

  return {
    state,
    userCollections,
    fetchSchema,
    getCollection,
    reset,
  };
}
