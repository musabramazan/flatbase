<script setup lang="ts">
const presets: Record<string, string> = {
  releases: `CREATE TABLE releases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT DEFAULT 'draft',
  author_id INTEGER REFERENCES authors(id),
  published_at TEXT
);`,
  invoices: `CREATE TABLE invoices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  customer_id INTEGER REFERENCES customers(id),
  amount_cents INTEGER NOT NULL,
  status TEXT DEFAULT 'open',
  due_date TEXT
);`,
  episodes: `CREATE TABLE episodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  cover_file_id TEXT REFERENCES _cms_files(id),
  duration_sec INTEGER
);`,
};

const activePreset = ref<"releases" | "invoices" | "episodes">("releases");
const sqlText = ref(presets.releases);

function selectPreset(name: "releases" | "invoices" | "episodes") {
  activePreset.value = name;
  sqlText.value = presets[name];
}

const parsed = computed(() => {
  const sql = sqlText.value;
  const tableMatch = sql.match(
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?([a-zA-Z0-9_]+)["`]?/i
  );
  const table = tableMatch?.[1] ?? "items";

  const bodyMatch = sql.match(/\(([\s\S]*)\)/);
  const lines = (bodyMatch?.[1] ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/,$/, ""))
    .filter((l) => l && !/^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)\b/i.test(l));

  const columns = lines.slice(0, 8).map((line) => {
    const parts = line.split(/\s+/);
    const name = (parts[0] ?? "col").replace(/["`]/g, "");
    const type = (parts[1] ?? "TEXT").toUpperCase();
    const ref = line.match(/REFERENCES\s+([a-zA-Z0-9_]+)/i)?.[1];
    const isPk = /PRIMARY\s+KEY/i.test(line);
    return {
      name,
      badge: isPk
        ? `${type} · PK`
        : ref
          ? `M2O → ${ref}`
          : name === "tenant_id"
            ? `${type} · $CURRENT_TENANT`
            : type,
      isTenant: name === "tenant_id",
      ref,
    };
  });

  const hasTenant = columns.some((c) => c.isTenant);
  const fields = columns.slice(0, 4).map((c) => (c.ref ? `${c.name}.id` : c.name));
  const filterLine = hasTenant
    ? `\n  filter: { status: { _eq: "published" } }, // $CURRENT_TENANT injected server-side`
    : `\n  limit: 25,`;
  const sdk = `// Auto-generated typed SDK + /api/items/${table} & /api/batch\nconst { data, meta } = await flatbase.items("${table}").list({\n  fields: [${fields.map((f) => `"${f}"`).join(", ")}],${filterLine}\n});`;

  return { table, columns, hasTenant, sdk };
});
</script>

<template>
  <div class="grid gap-4 lg:grid-cols-2">
    <!-- Left: Raw SQLite Input -->
    <div class="flex flex-col overflow-hidden rounded-[16px] bg-elevated">
      <div class="flex items-center justify-between bg-accented px-4 py-3">
        <div class="flex items-center gap-2 text-xs font-medium text-highlighted">
          <UIcon name="i-lucide-database" class="size-4 text-primary" />
          <span>SQLite DDL (D1)</span>
        </div>
        <div class="flex items-center gap-1">
          <UButton
            v-for="key in (['releases', 'invoices', 'episodes'] as const)"
            :key="key"
            :label="key"
            size="xs"
            :color="activePreset === key ? 'primary' : 'neutral'"
            :variant="activePreset === key ? 'solid' : 'ghost'"
            @click="selectPreset(key)"
          />
        </div>
      </div>

      <textarea
        v-model="sqlText"
        spellcheck="false"
        aria-label="SQLite CREATE TABLE SQL"
        class="min-h-[240px] flex-1 resize-none bg-muted/60 p-4 font-mono text-xs leading-relaxed text-default focus:outline-none"
      />
    </div>

    <!-- Right: Instant Introspected Edge API -->
    <div class="flex flex-col overflow-hidden rounded-[16px] bg-elevated">
      <div class="flex items-center justify-between bg-accented px-4 py-3">
        <div class="flex items-center gap-2 text-xs font-medium text-highlighted">
          <UIcon name="i-lucide-webhook" class="size-4 text-primary" />
          <span class="font-mono">/api/items/{{ parsed.table }}</span>
        </div>
        <span
          :class="[
            'rounded-full px-2.5 py-0.5 font-mono text-[11px]',
            parsed.hasTenant ? 'bg-primary/15 text-primary' : 'bg-muted text-muted',
          ]"
        >
          {{ parsed.hasTenant ? "Tenant isolated" : "Single-tenant" }}
        </span>
      </div>

      <div class="space-y-1 p-3">
        <div
          v-for="col in parsed.columns"
          :key="col.name"
          class="flex items-center justify-between rounded-[8px] bg-muted/70 px-3 py-2 text-xs"
        >
          <span class="font-medium text-highlighted">{{ col.name }}</span>
          <span class="font-mono text-muted">{{ col.badge }}</span>
        </div>
      </div>

      <pre
        class="mt-auto overflow-x-auto bg-muted/80 p-4 font-mono text-xs leading-relaxed text-default"
      ><code>{{ parsed.sdk }}</code></pre>
    </div>
  </div>
</template>
