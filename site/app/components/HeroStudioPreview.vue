<script setup lang="ts">
const activeTab = ref<"rest" | "rbac" | "realtime" | "mcp">("rest");

const onlyPublished = ref(true);
const scopeTenant = ref(true);
const hydrateAuthor = ref(true);

const events = ref([
  { id: 42, action: "posts.updated", tenant: "acme-studio", latency: "11 ms" },
  { id: 43, action: "posts.created", tenant: "acme-studio", latency: "9 ms" },
]);

let nextEventId = 44;

function emitRealtimeEvent() {
  events.value.unshift({
    id: nextEventId++,
    action: nextEventId % 2 === 0 ? "posts.updated" : "posts.created",
    tenant: scopeTenant.value ? "acme-studio" : "default",
    latency: `${7 + (nextEventId % 8)} ms`,
  });
  if (events.value.length > 4) events.value.pop();
}

const restOutput = computed(() => {
  const fields = hydrateAuthor.value ? "id,title,author_id.name" : "id,title,status";
  const params = [`fields=${fields}`];
  if (onlyPublished.value) params.push("filter[status][_eq]=published");
  if (scopeTenant.value) params.push("filter[tenant_id][_eq]=$CURRENT_TENANT");

  const item: Record<string, unknown> = {
    id: 42,
    title: "Zero-lock-in D1 schema introspection",
  };
  if (hydrateAuthor.value) {
    item.author_id = { name: "Amina Patel" };
  } else {
    item.status = onlyPublished.value ? "published" : "draft";
  }
  if (scopeTenant.value) {
    item.tenant_id = "acme-studio";
  }

  return `GET /api/items/posts?${params.join("\n  &")}\n\n${JSON.stringify({ data: [item] }, null, 2)}`;
});

const rbacOutput = computed(() => {
  const conditions: Record<string, unknown>[] = [];
  if (onlyPublished.value) conditions.push({ status: { _eq: "published" } });
  if (scopeTenant.value) conditions.push({ tenant_id: { _eq: "$CURRENT_TENANT" } });

  return JSON.stringify(
    {
      collection: "posts",
      action: "read",
      fields: hydrateAuthor.value ? ["id", "title", "author_id"] : ["id", "title", "status"],
      permissions: conditions.length > 1 ? { _and: conditions } : (conditions[0] ?? {}),
    },
    null,
    2
  );
});

const mcpOutput = computed(() => {
  const filter: Record<string, unknown> = {};
  if (onlyPublished.value) filter.status = { _eq: "published" };
  if (scopeTenant.value) filter.tenant_id = { _eq: "$CURRENT_TENANT" };

  return `POST /api/mcp\nAuthorization: Bearer yun_k_read_9f8a...\n\n${JSON.stringify(
    {
      jsonrpc: "2.0",
      method: "tools/call",
      params: {
        name: "query_items",
        arguments: {
          collection: "posts",
          fields: hydrateAuthor.value ? ["id", "title", "author_id.name"] : ["id", "title"],
          filter,
        },
      },
    },
    null,
    2
  )}`;
});

const tabs = [
  { id: "rest", label: "REST API", icon: "i-lucide-braces" },
  { id: "rbac", label: "RBAC Rule", icon: "i-lucide-shield-check" },
  { id: "realtime", label: "Realtime", icon: "i-lucide-radio" },
  { id: "mcp", label: "MCP Server", icon: "i-lucide-sparkles" },
] as const;
</script>

<template>
  <div
    class="rounded-xl border border-default bg-elevated/80 shadow-2xl ring-1 ring-primary/15 overflow-hidden backdrop-blur"
  >
    <!-- Top Studio Chrome -->
    <div
      class="flex flex-wrap items-center justify-between gap-3 border-b border-default bg-muted/60 px-4 py-3"
    >
      <div class="flex items-center gap-1.5">
        <UButton
          v-for="tab in tabs"
          :key="tab.id"
          :label="tab.label"
          :icon="tab.icon"
          size="xs"
          :color="activeTab === tab.id ? 'primary' : 'neutral'"
          :variant="activeTab === tab.id ? 'soft' : 'ghost'"
          @click="activeTab = tab.id"
        />
      </div>

      <div class="flex items-center gap-2 text-xs text-muted">
        <span class="size-2 rounded-full bg-primary animate-pulse" />
        <span class="font-mono">D1 Edge · 4 ms</span>
      </div>
    </div>

    <!-- Interactive Query / Policy Toggles -->
    <div
      v-if="activeTab !== 'realtime'"
      class="flex flex-wrap items-center gap-2 border-b border-muted bg-default/50 px-4 py-2.5"
    >
      <UButton
        size="xs"
        :color="onlyPublished ? 'primary' : 'neutral'"
        :variant="onlyPublished ? 'subtle' : 'outline'"
        icon="i-lucide-filter"
        label="status = published"
        @click="onlyPublished = !onlyPublished"
      />
      <UButton
        size="xs"
        :color="scopeTenant ? 'primary' : 'neutral'"
        :variant="scopeTenant ? 'subtle' : 'outline'"
        icon="i-lucide-building-2"
        label="$CURRENT_TENANT"
        @click="scopeTenant = !scopeTenant"
      />
      <UButton
        size="xs"
        :color="hydrateAuthor ? 'primary' : 'neutral'"
        :variant="hydrateAuthor ? 'subtle' : 'outline'"
        icon="i-lucide-git-branch"
        label="author_id.name"
        @click="hydrateAuthor = !hydrateAuthor"
      />
    </div>

    <!-- Content Body -->
    <div v-if="activeTab === 'realtime'" class="p-4 space-y-3 bg-default/70">
      <div class="flex items-center justify-between">
        <div class="text-xs text-muted">
          Room: <span class="font-mono text-default">{{ scopeTenant ? "acme-studio:posts" : "posts" }}</span>
          · Durable Object WebSocket Hibernation
        </div>
        <UButton
          size="xs"
          color="primary"
          variant="soft"
          icon="i-lucide-zap"
          label="Simulate event"
          @click="emitRealtimeEvent"
        />
      </div>

      <div class="divide-y divide-default rounded-lg border border-default bg-elevated/60">
        <div
          v-for="ev in events"
          :key="ev.id"
          class="flex items-center justify-between px-3.5 py-2.5 text-xs"
        >
          <div class="flex items-center gap-2.5">
            <UBadge :label="ev.action" color="primary" variant="subtle" size="xs" />
            <span class="font-mono text-default">#{{ ev.id }}</span>
            <span class="text-muted">tenant: {{ ev.tenant }}</span>
          </div>
          <span class="font-mono text-primary">{{ ev.latency }}</span>
        </div>
      </div>
    </div>

    <pre
      v-else
      class="overflow-x-auto bg-default/70 p-4 text-left font-mono text-xs leading-relaxed text-default"
    ><code>{{ activeTab === "rest" ? restOutput : activeTab === "rbac" ? rbacOutput : mcpOutput }}</code></pre>

    <!-- Bottom Status Strip -->
    <div
      class="flex items-center justify-between border-t border-default bg-muted/40 px-4 py-2 text-xs text-muted"
    >
      <span>
        {{
          activeTab === "rest"
            ? "Auto-introspected from sqlite_master"
            : activeTab === "rbac"
              ? "Visual Rule Builder · compiled before SQL"
              : activeTab === "realtime"
                ? "Zero idle billing via WebSocket Hibernation"
                : "8 RBAC-enforced JSON-RPC 2.0 tools"
        }}
      </span>
      <span class="font-mono text-toned">workers.dev</span>
    </div>
  </div>
</template>
