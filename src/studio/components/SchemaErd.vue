<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { Key, Maximize2, Minus, Plus } from "lucide-vue-next";
import type { CollectionSchema, RelationSchema } from "@shared/types";

interface Props {
  collections: CollectionSchema[];
  relations: RelationSchema[];
  selectedCollection: string | null;
}

interface NodePos {
  x: number;
  y: number;
}

const NODE_WIDTH = 248;
const HEADER_HEIGHT = 38;
const ROW_HEIGHT = 27;
const FOOTER_PADDING = 10;

const props = defineProps<Props>();
const emit = defineEmits<{
  select: [collection: string];
}>();

const positions = reactive<Record<string, NodePos>>({});
const hoveredCollection = ref<string | null>(null);
const zoom = ref(1);
const pan = reactive({ x: 32, y: 32 });

const dragState = ref<{
  mode: "node" | "pan";
  target?: string;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
} | null>(null);

function nodeHeight(col: CollectionSchema): number {
  return HEADER_HEIGHT + col.fields.length * ROW_HEIGHT + FOOTER_PADDING;
}

function layoutNodes() {
  const names = new Set(props.collections.map((c) => c.collection));
  const outgoingCount = new Map<string, number>();
  const incomingCount = new Map<string, number>();

  for (const col of props.collections) {
    outgoingCount.set(col.collection, 0);
    incomingCount.set(col.collection, 0);
  }

  for (const rel of props.relations) {
    if (!names.has(rel.manyCollection) || !names.has(rel.oneCollection)) continue;
    outgoingCount.set(rel.manyCollection, (outgoingCount.get(rel.manyCollection) ?? 0) + 1);
    incomingCount.set(rel.oneCollection, (incomingCount.get(rel.oneCollection) ?? 0) + 1);
  }

  // Tier 0: root tables with incoming FKs and 0 outgoing FKs
  // Tier 1: core tables with outgoing FKs (<=1 or also referenced)
  // Tier 2: junction / leaf tables with >=2 outgoing FKs or 0 incoming
  const tiers: [CollectionSchema[], CollectionSchema[], CollectionSchema[]] = [[], [], []];
  for (const col of props.collections) {
    const out = outgoingCount.get(col.collection) ?? 0;
    const inc = incomingCount.get(col.collection) ?? 0;
    if (out === 0 && inc > 0) {
      tiers[0].push(col);
    } else if (out >= 2 && inc === 0) {
      tiers[2].push(col);
    } else if (out > 0) {
      tiers[1].push(col);
    } else {
      tiers[0].push(col);
    }
  }

  const colSpacing = 330;
  const rowGap = 36;

  tiers.forEach((tierCols, tierIdx) => {
    let cursorY = 16;
    tierCols.forEach((col) => {
      positions[col.collection] = {
        x: 24 + tierIdx * colSpacing,
        y: cursorY,
      };
      cursorY += nodeHeight(col) + rowGap;
    });
  });
}

watch(
  () => props.collections.map((c) => c.collection).join(","),
  () => {
    layoutNodes();
  },
  { immediate: true }
);

function resetView() {
  zoom.value = 1;
  pan.x = 32;
  pan.y = 32;
  layoutNodes();
}

function fieldCenterY(col: CollectionSchema, fieldName: string): number {
  const pos = positions[col.collection] ?? { x: 0, y: 0 };
  const idx = col.fields.findIndex((f) => f.name === fieldName);
  const safeIdx = idx >= 0 ? idx : 0;
  return pos.y + HEADER_HEIGHT + safeIdx * ROW_HEIGHT + ROW_HEIGHT / 2;
}

const edges = computed(() => {
  const colMap = new Map(props.collections.map((c) => [c.collection, c]));
  return props.relations
    .map((rel) => {
      const fromCol = colMap.get(rel.manyCollection);
      const toCol = colMap.get(rel.oneCollection);
      if (!fromCol || !toCol) return null;

      const fromPos = positions[fromCol.collection] ?? { x: 0, y: 0 };
      const toPos = positions[toCol.collection] ?? { x: 0, y: 0 };

      const fromY = fieldCenterY(fromCol, rel.manyField);
      const toY = fieldCenterY(toCol, rel.onePrimaryKey);

      const fromCenter = fromPos.x + NODE_WIDTH / 2;
      const toCenter = toPos.x + NODE_WIDTH / 2;

      let x1: number;
      let x2: number;
      if (fromCenter >= toCenter) {
        x1 = fromPos.x;
        x2 = toPos.x + NODE_WIDTH;
      } else {
        x1 = fromPos.x + NODE_WIDTH;
        x2 = toPos.x;
      }

      const dx = Math.max(48, Math.abs(x2 - x1) * 0.5);
      const c1x = fromCenter >= toCenter ? x1 - dx : x1 + dx;
      const c2x = fromCenter >= toCenter ? x2 + dx : x2 - dx;

      const path = `M ${x1} ${fromY} C ${c1x} ${fromY}, ${c2x} ${toY}, ${x2} ${toY}`;
      const highlighted =
        hoveredCollection.value === rel.manyCollection ||
        hoveredCollection.value === rel.oneCollection ||
        props.selectedCollection === rel.manyCollection ||
        props.selectedCollection === rel.oneCollection;

      return {
        id: `${rel.manyCollection}.${rel.manyField}->${rel.oneCollection}.${rel.onePrimaryKey}`,
        rel,
        path,
        x1,
        y1: fromY,
        x2,
        y2: toY,
        midX: (x1 + x2) / 2,
        midY: (fromY + toY) / 2,
        highlighted,
      };
    })
    .filter((e): e is NonNullable<typeof e> => e !== null);
});

function startNodeDrag(collection: string, event: PointerEvent) {
  event.stopPropagation();
  emit("select", collection);
  const pos = positions[collection] ?? { x: 0, y: 0 };
  dragState.value = {
    mode: "node",
    target: collection,
    startX: event.clientX,
    startY: event.clientY,
    origX: pos.x,
    origY: pos.y,
  };
}

function startPan(event: PointerEvent) {
  dragState.value = {
    mode: "pan",
    startX: event.clientX,
    startY: event.clientY,
    origX: pan.x,
    origY: pan.y,
  };
}

function onPointerMove(event: PointerEvent) {
  if (!dragState.value) return;
  const dx = event.clientX - dragState.value.startX;
  const dy = event.clientY - dragState.value.startY;
  if (dragState.value.mode === "node" && dragState.value.target) {
    positions[dragState.value.target] = {
      x: Math.round(dragState.value.origX + dx / zoom.value),
      y: Math.round(dragState.value.origY + dy / zoom.value),
    };
  } else if (dragState.value.mode === "pan") {
    pan.x = dragState.value.origX + dx;
    pan.y = dragState.value.origY + dy;
  }
}

function stopDrag() {
  dragState.value = null;
}

function fkSet(col: CollectionSchema): Set<string> {
  return new Set(col.relations.map((r) => r.manyField));
}
</script>

<template>
  <div
    class="relative h-[560px] w-full overflow-hidden rounded-[10px] border border-line bg-subtle select-none"
    style="background-image: radial-gradient(#d5d3cc 1px, transparent 1px); background-size: 20px 20px;"
    @pointerdown="startPan"
    @pointermove="onPointerMove"
    @pointerup="stopDrag"
    @pointerleave="stopDrag"
  >
    <!-- Zoom & Fit Controls -->
    <div
      class="absolute right-3 top-3 z-20 flex items-center gap-1 rounded-[6px] border border-line bg-surface p-1"
      @pointerdown.stop
    >
      <button
        type="button"
        title="Zoom out"
        class="flex h-7 w-7 items-center justify-center rounded-[6px] text-muted hover:bg-raised hover:text-ink cursor-pointer"
        @click="zoom = Math.max(0.65, Number((zoom - 0.1).toFixed(2)))"
      >
        <Minus class="h-3.5 w-3.5" />
      </button>
      <span class="w-11 text-center font-mono text-[11px] tabular-nums text-ink">
        {{ Math.round(zoom * 100) }}%
      </span>
      <button
        type="button"
        title="Zoom in"
        class="flex h-7 w-7 items-center justify-center rounded-[6px] text-muted hover:bg-raised hover:text-ink cursor-pointer"
        @click="zoom = Math.min(1.35, Number((zoom + 0.1).toFixed(2)))"
      >
        <Plus class="h-3.5 w-3.5" />
      </button>
      <span class="mx-0.5 h-4 w-px bg-raised" />
      <button
        type="button"
        title="Reset layout"
        class="flex h-7 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium text-muted hover:bg-raised hover:text-ink cursor-pointer"
        @click="resetView"
      >
        <Maximize2 class="h-3 w-3" />
        <span>Fit</span>
      </button>
    </div>

    <div
      class="absolute bottom-3 left-3 z-20 rounded-[6px] border border-line bg-surface/95 px-2.5 py-1 text-[11px] text-muted"
    >
      Drag tables to arrange · Click any table to inspect columns
    </div>

    <!-- Transformed Canvas Layer -->
    <div
      class="relative h-full w-full origin-top-left"
      :style="{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }"
    >
      <!-- SVG Relation Curves -->
      <svg
        class="pointer-events-none absolute inset-0 overflow-visible"
        width="2000"
        height="1400"
      >
        <g v-for="edge in edges" :key="edge.id">
          <path
            :d="edge.path"
            fill="none"
            :stroke="edge.highlighted ? 'var(--accent)' : 'var(--control)'"
            :stroke-width="edge.highlighted ? 2 : 1.5"
          />
          <circle
            :cx="edge.x1"
            :cy="edge.y1"
            r="3.5"
            :fill="edge.highlighted ? 'var(--accent)' : 'var(--faint)'"
          />
          <circle
            :cx="edge.x2"
            :cy="edge.y2"
            r="3.5"
            fill="var(--surface)"
            :stroke="edge.highlighted ? 'var(--accent)' : 'var(--faint)'"
            stroke-width="1.75"
          />
        </g>
      </svg>

      <!-- Table Nodes -->
      <div
        v-for="col in props.collections"
        :key="col.collection"
        :style="{
          left: `${positions[col.collection]?.x ?? 0}px`,
          top: `${positions[col.collection]?.y ?? 0}px`,
          width: `${NODE_WIDTH}px`,
        }"
        @pointerdown="startNodeDrag(col.collection, $event)"
        @mouseenter="hoveredCollection = col.collection"
        @mouseleave="hoveredCollection = null"
        :class="[
          'absolute overflow-hidden rounded-[8px] border bg-surface transition-colors cursor-grab active:cursor-grabbing',
          props.selectedCollection === col.collection
            ? 'border-accent ring-2 ring-accent/20'
            : hoveredCollection === col.collection
              ? 'border-ink'
              : 'border-line',
        ]"
      >
        <!-- Node Header -->
        <div
          class="flex items-center justify-between border-b border-rule bg-subtle px-3"
          :style="{ height: `${HEADER_HEIGHT}px` }"
        >
          <span class="truncate font-mono text-[12px] font-medium text-ink">
            {{ col.collection }}
          </span>
          <span class="tabular-nums text-[11px] text-faint">
            {{ col.rowCount ?? 0 }}
          </span>
        </div>

        <!-- Column Rows -->
        <div class="py-1">
          <div
            v-for="field in col.fields"
            :key="field.name"
            class="flex items-center justify-between gap-2 px-3 text-[12px]"
            :style="{ height: `${ROW_HEIGHT}px` }"
          >
            <span class="flex min-w-0 items-center gap-1.5">
              <Key v-if="field.isPrimaryKey" class="h-3 w-3 shrink-0 text-accent" />
              <span
                v-else-if="fkSet(col).has(field.name)"
                class="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
              />
              <span v-else class="h-1.5 w-1.5 shrink-0 rounded-full bg-line" />
              <span
                :class="[
                  'truncate font-mono text-[11.5px]',
                  field.isPrimaryKey ? 'font-medium text-ink' : 'text-muted',
                ]"
              >
                {{ field.name }}
              </span>
            </span>

            <span class="shrink-0 font-mono text-[10.5px] text-faint">
              {{ field.sqlType }}
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
