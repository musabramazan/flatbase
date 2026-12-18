import type { FieldDisplayType, FieldMeta } from "@shared/types";

const KNOWN_DISPLAYS = new Set<FieldDisplayType>([
  "raw",
  "formatted-value",
  "badge",
  "boolean",
  "color",
  "image",
  "datetime",
  "datetime-relative",
  "link",
  "json",
]);

export function resolveFieldDisplay(field: FieldMeta): FieldDisplayType {
  if (field.display && KNOWN_DISPLAYS.has(field.display as FieldDisplayType)) {
    return field.display as FieldDisplayType;
  }

  if (field.interface === "file-image") return "image";
  if (field.name === "color" || field.name.endsWith("_color")) return "color";
  if (field.name === "status" || (field.choices && field.choices.length > 0)) return "badge";
  if (field.dataType === "boolean") return "boolean";
  if (field.dataType === "datetime") return "datetime-relative";
  if (field.dataType === "integer" || field.dataType === "float") return "formatted-value";
  if (field.dataType === "json") return "json";
  if (
    field.name === "url" ||
    field.name.endsWith("_url") ||
    field.name === "website" ||
    field.name === "email"
  ) {
    return "link";
  }
  return "raw";
}

export function isHexColor(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  return /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(raw.trim());
}

export function parseDateValue(raw: unknown): Date | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const str = String(raw).trim();
  const normalized = str.includes("T") ? str : `${str.replace(" ", "T")}Z`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function formatDatetime(raw: unknown): string {
  const date = parseDateValue(raw);
  if (!date) return raw === null || raw === undefined || raw === "" ? "—" : String(raw);
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)}`;
}

export function formatRelativeTime(
  raw: unknown,
  nowMs = Date.now()
): { relative: string; full: string } {
  const date = parseDateValue(raw);
  if (!date) {
    return {
      relative: raw === null || raw === undefined || raw === "" ? "—" : String(raw),
      full: "",
    };
  }

  const full = date.toISOString().replace("T", " ").slice(0, 19) + " UTC";
  const diffSec = Math.round((nowMs - date.getTime()) / 1000);
  const absSec = Math.abs(diffSec);
  const future = diffSec < 0;

  let text = "today";
  if (absSec < 60) {
    text = future ? "soon" : "just now";
  } else if (absSec < 3600) {
    const mins = Math.round(absSec / 60);
    text = future ? `in ${mins}m` : `${mins}m ago`;
  } else if (absSec < 86400) {
    const hours = Math.round(absSec / 3600);
    text = future ? `in ${hours}h` : `${hours}h ago`;
  } else if (absSec < 86400 * 30) {
    const days = Math.round(absSec / 86400);
    text = days === 0 ? "today" : future ? `in ${days}d` : `${days}d ago`;
  } else if (absSec < 86400 * 365) {
    const months = Math.max(1, Math.round(absSec / (86400 * 30)));
    text = future ? `in ${months}mo` : `${months}mo ago`;
  } else {
    const years = Math.max(1, Math.round(absSec / (86400 * 365)));
    text = future ? `in ${years}y` : `${years}y ago`;
  }

  return { relative: text, full };
}

export function formatNumberValue(raw: unknown): string {
  if (raw === null || raw === undefined || raw === "") return "—";
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return String(raw);
  return new Intl.NumberFormat("en-US").format(num);
}

export function summarizeJsonValue(raw: unknown): { summary: string; pretty: string } {
  if (raw === null || raw === undefined || raw === "") {
    return { summary: "—", pretty: "" };
  }
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {
        summary: raw.length > 24 ? `${raw.slice(0, 24)}…` : raw,
        pretty: raw,
      };
    }
  }
  if (Array.isArray(parsed)) {
    return {
      summary: `[${parsed.length} items]`,
      pretty: JSON.stringify(parsed, null, 2),
    };
  }
  if (parsed && typeof parsed === "object") {
    const keys = Object.keys(parsed as Record<string, unknown>);
    return {
      summary: `{${keys.length} ${keys.length === 1 ? "key" : "keys"}}`,
      pretty: JSON.stringify(parsed, null, 2),
    };
  }
  return {
    summary: String(parsed),
    pretty: String(parsed),
  };
}

export function statusBadgeVariant(
  value: unknown
): "positive" | "warning" | "neutral" | "outline" {
  const str = String(value ?? "").toLowerCase();
  if (str === "published" || str === "active" || str === "done" || str === "approved") {
    return "positive";
  }
  if (str === "draft" || str === "invited" || str === "pending" || str === "review") {
    return "warning";
  }
  if (str === "archived" || str === "suspended" || str === "closed") {
    return "neutral";
  }
  return "outline";
}

const SAFE_LINK_PROTOCOLS = new Set(["http:", "https:", "mailto:", "tel:"]);

export function formatLinkHref(raw: unknown, fieldName: string): string {
  const str = String(raw ?? "").trim();
  if (!str) return "";
  if (
    (fieldName === "email" || (str.includes("@") && !str.includes(":") && !str.startsWith("/"))) &&
    !/[\s<>]/.test(str)
  ) {
    return `mailto:${str}`;
  }
  if (str.startsWith("/") && !str.startsWith("//")) {
    return str;
  }
  try {
    const parsed = new URL(str);
    return SAFE_LINK_PROTOCOLS.has(parsed.protocol) ? str : "";
  } catch {
    return "";
  }
}

export function sanitizeImageSrc(raw: unknown): string {
  const str = String(raw ?? "").trim();
  if (!str) return "";
  if (str.startsWith("/api/assets/") && !str.startsWith("//")) {
    return str;
  }
  try {
    const parsed = new URL(str);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? str : "";
  } catch {
    return "";
  }
}
