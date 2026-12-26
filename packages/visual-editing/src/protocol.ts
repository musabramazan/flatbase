export const VISUAL_EDITING_PROTOCOL_VERSION = 1 as const;

export type VisualEditMode = "edit" | "browse";

export interface VisualEditTarget {
  collection: string;
  item: string;
  fields?: string[];
  /** Phase 1 ships "drawer" mode. */
  mode?: "drawer";
  /** Optional human-friendly label shown in the hover pill & drawer header. */
  label?: string;
}

export interface VisualSavedDetail {
  collection: string;
  item: string;
  fields?: string[];
}

export type ClientToHostMessage =
  | {
      type: "flatbase:hello";
      v: typeof VISUAL_EDITING_PROTOCOL_VERSION;
      path: string;
      dir?: "ltr" | "rtl";
    }
  | {
      type: "flatbase:edit";
      v: typeof VISUAL_EDITING_PROTOCOL_VERSION;
      target: VisualEditTarget;
    }
  | {
      type: "flatbase:navigate";
      v: typeof VISUAL_EDITING_PROTOCOL_VERSION;
      path: string;
      dir?: "ltr" | "rtl";
    };

export type HostToClientMessage =
  | {
      type: "flatbase:init";
      v: typeof VISUAL_EDITING_PROTOCOL_VERSION;
      mode: VisualEditMode;
      siteId?: string;
      token?: string;
      expiresAt?: number;
    }
  | {
      type: "flatbase:mode";
      v: typeof VISUAL_EDITING_PROTOCOL_VERSION;
      mode: VisualEditMode;
    }
  | {
      type: "flatbase:token-refresh";
      v: typeof VISUAL_EDITING_PROTOCOL_VERSION;
      token: string;
      expiresAt?: number;
    }
  | {
      type: "flatbase:saved";
      v: typeof VISUAL_EDITING_PROTOCOL_VERSION;
      collection: string;
      item: string;
      fields?: string[];
    };

/**
 * Encodes a VisualEditTarget into a delimiter-safe `data-flatbase` attribute string
 * using URI encoding so IDs, labels, or nested field names containing `:`, `,`, or `;`
 * never collide.
 */
export function setAttr(target: VisualEditTarget): string {
  const parts: string[] = [
    `collection:${encodeURIComponent(target.collection)}`,
    `item:${encodeURIComponent(String(target.item))}`,
  ];
  if (target.fields && target.fields.length > 0) {
    parts.push(`fields:${target.fields.map((f) => encodeURIComponent(f)).join(",")}`);
  }
  if (target.mode) {
    parts.push(`mode:${encodeURIComponent(target.mode)}`);
  }
  if (target.label) {
    parts.push(`label:${encodeURIComponent(target.label)}`);
  }
  return parts.join(";");
}

/**
 * Decodes a `data-flatbase` attribute string back into a VisualEditTarget.
 * Returns null if `collection` or `item` is missing or malformed.
 */
export function parseAttr(raw: string | null | undefined): VisualEditTarget | null {
  if (!raw || typeof raw !== "string") return null;
  let collection = "";
  let item = "";
  let fields: string[] | undefined;
  let mode: "drawer" | undefined;
  let label: string | undefined;

  for (const segment of raw.split(";")) {
    const trimmed = segment.trim();
    if (!trimmed) continue;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    const val = trimmed.slice(colonIdx + 1).trim();
    try {
      if (key === "collection") {
        collection = decodeURIComponent(val);
      } else if (key === "item") {
        item = decodeURIComponent(val);
      } else if (key === "fields") {
        const list = val
          .split(",")
          .map((s) => decodeURIComponent(s.trim()))
          .filter(Boolean);
        if (list.length > 0) fields = list;
      } else if (key === "mode" && decodeURIComponent(val) === "drawer") {
        mode = "drawer";
      } else if (key === "label") {
        label = decodeURIComponent(val);
      }
    } catch {
      return null;
    }
  }

  if (!collection || !item) return null;
  return {
    collection,
    item,
    ...(fields ? { fields } : {}),
    ...(mode ? { mode } : {}),
    ...(label ? { label } : {}),
  };
}

export function normalizeOrigins(input: string | string[]): string[] {
  const list = Array.isArray(input) ? input : [input];
  const out = new Set<string>();
  for (const item of list) {
    try {
      const parsed = new URL(item);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        out.add(parsed.origin);
      }
    } catch {
      // ignore invalid origin strings
    }
  }
  return Array.from(out);
}
