import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function humanizeName(name: string): string {
  return name
    .replace(/^_cms_/, "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function formatDisplayTemplate(
  template: string | null | undefined,
  row: Record<string, unknown>,
  fallbackKey?: string | null
): string {
  if (template) {
    const rendered = template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => {
      const val = row[key];
      return val === null || val === undefined ? "" : String(val);
    });
    if (rendered.trim().length > 0) return rendered;
  }

  for (const candidate of ["name", "title", "label", "email", "slug"]) {
    const val = row[candidate];
    if (val !== null && val !== undefined && String(val).trim() !== "") {
      return String(val);
    }
  }

  if (fallbackKey && row[fallbackKey] !== undefined) {
    return `#${String(row[fallbackKey])}`;
  }
  return "Item";
}
