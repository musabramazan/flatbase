import { formatLinkHref, sanitizeImageSrc } from "./display";

export type MarkdownInlineToken =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "italic"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; label: string; href: string }
  | { type: "image"; alt: string; src: string };

export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3; tokens: MarkdownInlineToken[] }
  | { type: "paragraph"; tokens: MarkdownInlineToken[] }
  | { type: "blockquote"; tokens: MarkdownInlineToken[] }
  | { type: "code"; text: string }
  | { type: "list"; ordered: boolean; items: MarkdownInlineToken[][] }
  | { type: "hr" };

const INLINE_PATTERN =
  /(`[^`]+`|!\[[^\]]*\]\([^)\s]+\)|\[[^\]]+\]\([^)\s]+\)|\*\*[^*]+\*\*|\*[^*]+\*)/g;

export function parseInlineMarkdown(line: string): MarkdownInlineToken[] {
  const tokens: MarkdownInlineToken[] = [];
  let lastIndex = 0;

  for (const match of line.matchAll(INLINE_PATTERN)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      tokens.push({ type: "text", text: line.slice(lastIndex, idx) });
    }

    const raw = match[0]!;
    if (raw.startsWith("`") && raw.endsWith("`")) {
      tokens.push({ type: "code", text: raw.slice(1, -1) });
    } else if (raw.startsWith("![")) {
      const m = raw.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/);
      if (m) {
        const safeSrc = sanitizeImageSrc(m[2]!);
        if (safeSrc) {
          tokens.push({ type: "image", alt: m[1]!, src: safeSrc });
        } else if (m[1]) {
          tokens.push({ type: "text", text: m[1] });
        }
      }
    } else if (raw.startsWith("[")) {
      const m = raw.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
      if (m) {
        const safeHref = formatLinkHref(m[2]!, "url");
        if (safeHref) {
          tokens.push({ type: "link", label: m[1]!, href: safeHref });
        } else {
          tokens.push({ type: "text", text: m[1]! });
        }
      }
    } else if (raw.startsWith("**") && raw.endsWith("**")) {
      tokens.push({ type: "bold", text: raw.slice(2, -2) });
    } else if (raw.startsWith("*") && raw.endsWith("*")) {
      tokens.push({ type: "italic", text: raw.slice(1, -1) });
    } else {
      tokens.push({ type: "text", text: raw });
    }

    lastIndex = idx + raw.length;
  }

  if (lastIndex < line.length) {
    tokens.push({ type: "text", text: line.slice(lastIndex) });
  }

  return tokens;
}

/**
 * Pure AST Markdown parser rendered natively via Vue templates (no raw HTML injection).
 * Every link and image URL is validated through `formatLinkHref` / `sanitizeImageSrc`.
 */
export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  if (!source.trim()) return [];

  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  let listOrdered: boolean | null = null;
  let listItems: MarkdownInlineToken[][] = [];

  const flushList = () => {
    if (listOrdered === null) return;
    blocks.push({ type: "list", ordered: listOrdered, items: listItems });
    listOrdered = null;
    listItems = [];
  };

  for (const rawLine of lines) {
    if (rawLine.trim().startsWith("```")) {
      flushList();
      if (inCode) {
        blocks.push({ type: "code", text: codeLines.join("\n") });
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }

    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }

    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushList();
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      flushList();
      blocks.push({ type: "hr" });
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      flushList();
      const level = headingMatch[1]!.length as 1 | 2 | 3;
      blocks.push({ type: "heading", level, tokens: parseInlineMarkdown(headingMatch[2]!) });
      continue;
    }

    const quoteMatch = trimmed.match(/^>\s?(.*)$/);
    if (quoteMatch) {
      flushList();
      blocks.push({ type: "blockquote", tokens: parseInlineMarkdown(quoteMatch[1]!) });
      continue;
    }

    const ulMatch = trimmed.match(/^[-*]\s+(.+)$/);
    if (ulMatch) {
      if (listOrdered !== false) {
        flushList();
        listOrdered = false;
      }
      listItems.push(parseInlineMarkdown(ulMatch[1]!));
      continue;
    }

    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listOrdered !== true) {
        flushList();
        listOrdered = true;
      }
      listItems.push(parseInlineMarkdown(olMatch[1]!));
      continue;
    }

    flushList();
    blocks.push({ type: "paragraph", tokens: parseInlineMarkdown(trimmed) });
  }

  if (inCode && codeLines.length > 0) {
    blocks.push({ type: "code", text: codeLines.join("\n") });
  }
  flushList();

  return blocks;
}
