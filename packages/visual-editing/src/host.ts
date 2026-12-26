import {
  normalizeOrigins,
  VISUAL_EDITING_PROTOCOL_VERSION,
  type ClientToHostMessage,
  type HostToClientMessage,
  type VisualEditMode,
  type VisualEditTarget,
  type VisualSavedDetail,
} from "./protocol.js";

export type { VisualEditMode, VisualEditTarget, VisualSavedDetail };

export interface VisualEditorHostOptions {
  /** Getter returning the current preview <iframe> element. */
  getIframe: () => HTMLIFrameElement | null;
  /** Exact origin allowlist for the previewed site(s). */
  allowedOrigins: string[];
  /** Initial mode sent upon handshake (defaults to "edit"). */
  initialMode?: VisualEditMode;
  /** Optional site ID passed in `flatbase:init`. */
  siteId?: string;
  /** Optional async/sync provider returning a short-lived read-only preview token. */
  getPreviewToken?: () => Promise<{ token: string; expiresAt?: number } | null> | { token: string; expiresAt?: number } | null;
  /** Called once the client site completes the `flatbase:hello` handshake. */
  onReady?: (info: { origin: string; path: string; dir: "ltr" | "rtl" }) => void;
  /** Called when the user clicks an editable `[data-flatbase]` element in the iframe. */
  onEdit: (target: VisualEditTarget) => void;
  /** Called when the client site navigates via SPA routing. */
  onNavigate?: (info: { path: string; dir: "ltr" | "rtl" }) => void;
}

export interface VisualEditorHostHandle {
  /** Switch the preview iframe between Edit and Browse mode. */
  setMode: (mode: VisualEditMode) => void;
  /** Inform the preview iframe that a record was saved so it can refresh in place. */
  notifySaved: (detail: VisualSavedDetail) => void;
  /** Push a refreshed preview token to the iframe without touching the URL. */
  sendToken: (token: string, expiresAt?: number) => void;
  /** Disconnect message listeners. */
  destroy: () => void;
}

/**
 * Reusable host-side postMessage bridge for Flatbase Visual Editing.
 * Used by Flatbase Studio (`/edit/:siteId`) AND embeddable directly inside
 * any custom app admin (e.g. Draftwrap Admin) so you can host the preview iframe
 * natively with your own auth and edit drawer.
 */
export function createVisualEditorHost(options: VisualEditorHostOptions): VisualEditorHostHandle {
  const allowedSet = new Set(normalizeOrigins(options.allowedOrigins));
  let activeOrigin: string | null = null;
  let currentMode: VisualEditMode = options.initialMode ?? "edit";
  let destroyed = false;

  function postToClient(msg: HostToClientMessage) {
    if (destroyed || !activeOrigin) return;
    const iframe = options.getIframe();
    if (!iframe?.contentWindow) return;
    iframe.contentWindow.postMessage(msg, activeOrigin);
  }

  async function onMessage(evt: MessageEvent) {
    if (destroyed) return;
    const iframe = options.getIframe();
    if (!iframe?.contentWindow || evt.source !== iframe.contentWindow) return;
    if (!allowedSet.has(evt.origin)) return;

    const data = evt.data as ClientToHostMessage | null;
    if (!data || typeof data !== "object" || data.v !== VISUAL_EDITING_PROTOCOL_VERSION) return;

    if (data.type === "flatbase:hello") {
      activeOrigin = evt.origin;
      const tokenPayload = options.getPreviewToken ? await options.getPreviewToken() : null;
      if (destroyed) return;
      postToClient({
        type: "flatbase:init",
        v: VISUAL_EDITING_PROTOCOL_VERSION,
        mode: currentMode,
        ...(options.siteId ? { siteId: options.siteId } : {}),
        ...(tokenPayload?.token ? { token: tokenPayload.token } : {}),
        ...(tokenPayload?.expiresAt ? { expiresAt: tokenPayload.expiresAt } : {}),
      });
      options.onReady?.({
        origin: evt.origin,
        path: data.path || "/",
        dir: data.dir === "rtl" ? "rtl" : "ltr",
      });
    } else if (data.type === "flatbase:edit") {
      if (activeOrigin && evt.origin !== activeOrigin) return;
      if (!data.target?.collection || !data.target?.item) return;
      options.onEdit(data.target);
    } else if (data.type === "flatbase:navigate") {
      if (activeOrigin && evt.origin !== activeOrigin) return;
      options.onNavigate?.({
        path: data.path || "/",
        dir: data.dir === "rtl" ? "rtl" : "ltr",
      });
    }
  }

  window.addEventListener("message", onMessage);

  return {
    setMode(mode: VisualEditMode) {
      currentMode = mode;
      postToClient({
        type: "flatbase:mode",
        v: VISUAL_EDITING_PROTOCOL_VERSION,
        mode,
      });
    },
    notifySaved(detail: VisualSavedDetail) {
      postToClient({
        type: "flatbase:saved",
        v: VISUAL_EDITING_PROTOCOL_VERSION,
        collection: String(detail.collection),
        item: String(detail.item),
        ...(Array.isArray(detail.fields) ? { fields: Array.from(detail.fields, String) } : {}),
      });
    },
    sendToken(token: string, expiresAt?: number) {
      postToClient({
        type: "flatbase:token-refresh",
        v: VISUAL_EDITING_PROTOCOL_VERSION,
        token,
        ...(expiresAt ? { expiresAt } : {}),
      });
    },
    destroy() {
      destroyed = true;
      window.removeEventListener("message", onMessage);
    },
  };
}
