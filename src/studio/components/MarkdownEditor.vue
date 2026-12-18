<script setup lang="ts">
import { computed, ref } from "vue";
import {
  Bold,
  Code,
  Heading2,
  ImagePlus,
  Italic,
  Link2,
  List,
  Quote,
} from "lucide-vue-next";
import type { CmsFile } from "@shared/types";
import { parseMarkdownBlocks } from "@/lib/markdown";
import FilePickerModal from "@/components/FilePickerModal.vue";
import SegmentedControl from "@/components/ui/SegmentedControl.vue";

interface Props {
  modelValue: string;
  readonly?: boolean;
  rows?: number;
  placeholder?: string;
}

const props = withDefaults(defineProps<Props>(), {
  modelValue: "",
  readonly: false,
  rows: 6,
  placeholder: "Write Markdown content...",
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const mode = ref<"write" | "preview">("write");
const textareaRef = ref<HTMLTextAreaElement | null>(null);
const pickerOpen = ref(false);

const blocks = computed(() => parseMarkdownBlocks(props.modelValue));

function wrapSelection(prefix: string, suffix = "", fallback = "text") {
  if (props.readonly) return;
  const el = textareaRef.value;
  const current = props.modelValue ?? "";
  if (!el) {
    emit("update:modelValue", `${current}${prefix}${fallback}${suffix}`);
    return;
  }
  const start = el.selectionStart ?? current.length;
  const end = el.selectionEnd ?? current.length;
  const selected = current.slice(start, end) || fallback;
  const next = current.slice(0, start) + prefix + selected + suffix + current.slice(end);
  emit("update:modelValue", next);

  requestAnimationFrame(() => {
    el.focus();
    const cursorStart = start + prefix.length;
    el.setSelectionRange(cursorStart, cursorStart + selected.length);
  });
}

function handleInsertImage(file: CmsFile) {
  const alt = (file.title || file.filename_download).replace(/[\[\]]/g, "");
  wrapSelection(`\n![${alt}](${file.url})\n`, "", "");
  pickerOpen.value = false;
}
</script>

<template>
  <div class="overflow-hidden rounded-[6px] border border-control bg-surface">
    <!-- Toolbar -->
    <div
      class="flex flex-wrap items-center justify-between gap-2 border-b border-rule bg-subtle px-2 py-1.5"
    >
      <SegmentedControl
        :model-value="mode"
        size="sm"
        aria-label="Markdown editor mode"
        :options="[
          { value: 'write', label: 'Write' },
          { value: 'preview', label: 'Preview' },
        ]"
        @update:model-value="(val) => (mode = val as 'write' | 'preview')"
      />

      <div v-if="!props.readonly && mode === 'write'" class="flex items-center gap-0.5">
        <button
          type="button"
          title="Heading"
          aria-label="Insert heading"
          class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-raised hover:text-ink"
          @click="wrapSelection('## ', '', 'Heading')"
        >
          <Heading2 class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Bold"
          aria-label="Bold"
          class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-raised hover:text-ink"
          @click="wrapSelection('**', '**', 'bold text')"
        >
          <Bold class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Italic"
          aria-label="Italic"
          class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-raised hover:text-ink"
          @click="wrapSelection('*', '*', 'italic text')"
        >
          <Italic class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Inline code"
          aria-label="Inline code"
          class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-raised hover:text-ink"
          @click="wrapSelection('`', '`', 'code')"
        >
          <Code class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Quote"
          aria-label="Blockquote"
          class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-raised hover:text-ink"
          @click="wrapSelection('> ', '', 'Quote')"
        >
          <Quote class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Bullet list"
          aria-label="Bullet list"
          class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-raised hover:text-ink"
          @click="wrapSelection('- ', '', 'List item')"
        >
          <List class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          title="Link"
          aria-label="Insert link"
          class="flex h-6 w-6 cursor-pointer items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-raised hover:text-ink"
          @click="wrapSelection('[', '](https://)', 'link text')"
        >
          <Link2 class="h-3.5 w-3.5" />
        </button>
        <div class="mx-1 h-3.5 w-px bg-line" />
        <button
          type="button"
          title="Insert image from R2"
          aria-label="Insert image from R2"
          class="inline-flex h-6 cursor-pointer items-center gap-1 rounded-[4px] px-1.5 text-[11px] font-medium text-muted transition-colors hover:bg-raised hover:text-ink"
          @click="pickerOpen = true"
        >
          <ImagePlus class="h-3.5 w-3.5" />
          <span>R2 Image</span>
        </button>
      </div>
    </div>

    <!-- Write Area -->
    <textarea
      v-if="mode === 'write'"
      ref="textareaRef"
      :value="props.modelValue"
      :rows="props.rows"
      :readonly="props.readonly"
      :placeholder="props.placeholder"
      @input="emit('update:modelValue', ($event.target as HTMLTextAreaElement).value)"
      class="block w-full resize-y bg-surface px-3 py-2 font-mono text-xs leading-relaxed text-ink placeholder:text-faint focus:outline-none read-only:bg-ground read-only:text-muted"
    />

    <!-- Native AST Live Preview (zero raw HTML injection) -->
    <div v-else class="min-h-[120px] max-h-80 space-y-2 overflow-y-auto bg-surface px-3.5 py-2.5">
      <p v-if="blocks.length === 0" class="text-xs italic text-faint">
        Nothing to preview yet.
      </p>

      <template v-for="(block, bIdx) in blocks" :key="bIdx">
        <hr v-if="block.type === 'hr'" class="my-3 border-rule" />

        <pre
          v-else-if="block.type === 'code'"
          class="overflow-x-auto rounded-[6px] border border-line bg-ground p-3 font-mono text-[11.5px] leading-relaxed text-ink"
        ><code>{{ block.text }}</code></pre>

        <component
          :is="`h${block.level}`"
          v-else-if="block.type === 'heading'"
          :class="[
            'font-semibold text-ink',
            block.level === 1 ? 'text-base' : block.level === 2 ? 'text-[14px]' : 'text-[13px]',
          ]"
        >
          <template v-for="(tok, tIdx) in block.tokens" :key="tIdx">
            <strong v-if="tok.type === 'bold'" class="font-semibold">{{ tok.text }}</strong>
            <em v-else-if="tok.type === 'italic'" class="italic">{{ tok.text }}</em>
            <code v-else-if="tok.type === 'code'" class="rounded-[4px] bg-raised px-1 py-0.5 font-mono text-[12px]">{{ tok.text }}</code>
            <a
              v-else-if="tok.type === 'link'"
              :href="tok.href"
              target="_blank"
              rel="noopener noreferrer"
              class="text-accent underline underline-offset-2"
            >{{ tok.label }}</a>
            <template v-else-if="tok.type === 'text'">{{ tok.text }}</template>
          </template>
        </component>

        <blockquote
          v-else-if="block.type === 'blockquote'"
          class="border-l-2 border-control pl-3 text-[13px] italic text-muted"
        >
          <template v-for="(tok, tIdx) in block.tokens" :key="tIdx">
            <strong v-if="tok.type === 'bold'" class="font-semibold text-ink">{{ tok.text }}</strong>
            <em v-else-if="tok.type === 'italic'" class="italic">{{ tok.text }}</em>
            <code v-else-if="tok.type === 'code'" class="rounded-[4px] bg-raised px-1 py-0.5 font-mono text-[12px]">{{ tok.text }}</code>
            <a
              v-else-if="tok.type === 'link'"
              :href="tok.href"
              target="_blank"
              rel="noopener noreferrer"
              class="text-accent underline underline-offset-2"
            >{{ tok.label }}</a>
            <template v-else-if="tok.type === 'text'">{{ tok.text }}</template>
          </template>
        </blockquote>

        <component
          :is="block.ordered ? 'ol' : 'ul'"
          v-else-if="block.type === 'list'"
          :class="[
            'space-y-1 pl-5 text-[13px] text-ink',
            block.ordered ? 'list-decimal' : 'list-disc',
          ]"
        >
          <li v-for="(itemTokens, iIdx) in block.items" :key="iIdx">
            <template v-for="(tok, tIdx) in itemTokens" :key="tIdx">
              <strong v-if="tok.type === 'bold'" class="font-semibold">{{ tok.text }}</strong>
              <em v-else-if="tok.type === 'italic'" class="italic">{{ tok.text }}</em>
              <code v-else-if="tok.type === 'code'" class="rounded-[4px] bg-raised px-1 py-0.5 font-mono text-[12px]">{{ tok.text }}</code>
              <a
                v-else-if="tok.type === 'link'"
                :href="tok.href"
                target="_blank"
                rel="noopener noreferrer"
                class="text-accent underline underline-offset-2"
              >{{ tok.label }}</a>
              <img
                v-else-if="tok.type === 'image'"
                :src="tok.src"
                :alt="tok.alt"
                referrerpolicy="no-referrer"
                class="my-2 max-h-64 rounded-[6px] border border-line object-contain"
              />
              <template v-else>{{ tok.text }}</template>
            </template>
          </li>
        </component>

        <p v-else class="text-[13px] leading-relaxed text-ink">
          <template v-for="(tok, tIdx) in block.tokens" :key="tIdx">
            <strong v-if="tok.type === 'bold'" class="font-semibold">{{ tok.text }}</strong>
            <em v-else-if="tok.type === 'italic'" class="italic">{{ tok.text }}</em>
            <code v-else-if="tok.type === 'code'" class="rounded-[4px] bg-raised px-1 py-0.5 font-mono text-[12px]">{{ tok.text }}</code>
            <a
              v-else-if="tok.type === 'link'"
              :href="tok.href"
              target="_blank"
              rel="noopener noreferrer"
              class="text-accent underline underline-offset-2"
            >{{ tok.label }}</a>
            <img
              v-else-if="tok.type === 'image'"
              :src="tok.src"
              :alt="tok.alt"
              referrerpolicy="no-referrer"
              class="my-2 max-h-64 rounded-[6px] border border-line object-contain"
            />
            <template v-else>{{ tok.text }}</template>
          </template>
        </p>
      </template>
    </div>

    <FilePickerModal
      :open="pickerOpen"
      images-only
      @update:open="(val) => (pickerOpen = val)"
      @select="handleInsertImage"
    />
  </div>
</template>
