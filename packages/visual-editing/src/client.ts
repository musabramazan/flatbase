import {
  normalizeOrigins,
  parseAttr,
  VISUAL_EDITING_PROTOCOL_VERSION,
  type ClientToHostMessage,
  type HostToClientMessage,
  type VisualEditMode,
  type VisualEditTarget,
  type VisualSavedDetail,
} from "./protocol.js";

export interface ApplyOptions {
  /**
   * Trusted host origin(s) allowed to activate visual editing — e.g. your Flatbase Studio URL
   * and/or your own app admin URL (like `https://admin.draftwrap.com`).
   */
  flatbaseUrl: string | string[];
  /** Called after an item is saved in the host drawer so the frontend can refresh data. */
  onSaved?: (detail: VisualSavedDetail) => void;
  /** Called when the host delivers or refreshes a short-lived read-only preview token. */
  onPreviewToken?: (token: string, expiresAt?: number) => void;
  /** Called when the host toggles Edit vs. Browse mode. */
  onModeChange?: (mode: VisualEditMode) => void;
  /** Custom attribute name (defaults to `data-flatbase`). */
  attribute?: string;
}

export interface VisualEditingHandle {
  /** Tears down all listeners, observers, and the Shadow DOM overlay host. */
  remove: () => void;
  /** Temporarily pauses overlays without destroying the handshake; returns `{ enable }`. */
  disable: () => { enable: () => void };
  /** Programmatically switch between Edit and Browse mode. */
  setMode: (mode: VisualEditMode) => void;
}

const NOOP_HANDLE: VisualEditingHandle = {
  remove: () => {},
  disable: () => ({ enable: () => {} }),
  setMode: () => {},
};

const OVERLAY_STYLES = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483646;
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
.fb-box {
  position: fixed;
  pointer-events: none;
  border: 1.5px dashed rgba(215, 25, 33, 0.55);
  border-radius: 6px;
  box-sizing: border-box;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.fb-box.is-hovered {
  border-style: solid;
  border-color: #D71921;
  background: rgba(215, 25, 33, 0.06);
}
.fb-pill {
  position: absolute;
  top: -24px;
  left: -1px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #12131A;
  color: #F4F4F6;
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  letter-spacing: 0.01em;
  white-space: nowrap;
  pointer-events: auto;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.22);
  opacity: 0;
  transform: translateY(2px);
  transition: opacity 120ms ease, transform 120ms ease;
}
.fb-box.is-hovered .fb-pill {
  opacity: 1;
  transform: translateY(0);
}
.fb-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: #D71921;
  flex-shrink: 0;
}
`;

/**
 * Activates the Flatbase Visual Editing overlay on the client site.
 * Immediately no-ops when not inside a trusted parent iframe (`window.parent === window`).
 */
export function apply(options: ApplyOptions): VisualEditingHandle {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return NOOP_HANDLE;
  }
  if (window.parent === window) {
    return NOOP_HANDLE;
  }

  const trustedOrigins = normalizeOrigins(options.flatbaseUrl);
  if (trustedOrigins.length === 0) {
    return NOOP_HANDLE;
  }

  const attrName = options.attribute ?? "data-flatbase";
  let activeHostOrigin: string | null = null;
  let mode: VisualEditMode = "edit";
  let paused = false;
  let destroyed = false;

  let hostEl: HTMLDivElement | null = null;
  let shadow: ShadowRoot | null = null;
  let hoveredEl: HTMLElement | null = null;
  let rafId = 0;

  const boxByEl = new Map<HTMLElement, { box: HTMLDivElement; target: VisualEditTarget }>();
  let mutationObserver: MutationObserver | null = null;
  let resizeObserver: ResizeObserver | null = null;

  function currentDir(): "ltr" | "rtl" {
    const dir = document.documentElement.getAttribute("dir") || document.body?.dir || "ltr";
    return dir.toLowerCase() === "rtl" ? "rtl" : "ltr";
  }

  function currentPath(): string {
    return `${window.location.pathname}${window.location.search}${window.location.hash}`;
  }

  function postToHost(msg: ClientToHostMessage) {
    if (destroyed) return;
    if (activeHostOrigin) {
      window.parent.postMessage(msg, activeHostOrigin);
      return;
    }
    for (const origin of trustedOrigins) {
      window.parent.postMessage(msg, origin);
    }
  }

  function triggerEdit(target: VisualEditTarget) {
    if (!activeHostOrigin || mode !== "edit" || paused) return;
    postToHost({
      type: "flatbase:edit",
      v: VISUAL_EDITING_PROTOCOL_VERSION,
      target,
    });
  }

  function ensureOverlayHost() {
    if (hostEl || destroyed) return;
    hostEl = document.createElement("div");
    hostEl.setAttribute("data-flatbase-overlay-host", "true");
    shadow = hostEl.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = OVERLAY_STYLES;
    shadow.appendChild(style);
    document.documentElement.appendChild(hostEl);
  }

  function clearBoxes() {
    for (const { box } of boxByEl.values()) {
      box.remove();
    }
    boxByEl.clear();
  }

  function updateBoxGeometry(el: HTMLElement, box: HTMLDivElement) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      box.style.display = "none";
      return;
    }
    box.style.display = "block";
    box.style.top = `${rect.top}px`;
    box.style.left = `${rect.left}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
    box.classList.toggle("is-hovered", el === hoveredEl);
  }

  function scheduleLayout() {
    if (rafId || destroyed) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = 0;
      if (destroyed || paused || mode !== "edit" || !activeHostOrigin) return;
      for (const [el, entry] of boxByEl.entries()) {
        if (!el.isConnected) {
          entry.box.remove();
          boxByEl.delete(el);
          continue;
        }
        updateBoxGeometry(el, entry.box);
      }
    });
  }

  function syncElements() {
    if (destroyed || !activeHostOrigin) return;
    if (paused || mode !== "edit") {
      clearBoxes();
      return;
    }
    ensureOverlayHost();
    if (!shadow) return;

    const found = new Set<HTMLElement>();
    const nodes = document.querySelectorAll<HTMLElement>(`[${attrName}]`);
    nodes.forEach((el) => {
      const target = parseAttr(el.getAttribute(attrName));
      if (!target) return;
      found.add(el);
      const existing = boxByEl.get(el);
      if (existing) {
        existing.target = target;
        updateBoxGeometry(el, existing.box);
        return;
      }

      const box = document.createElement("div");
      box.className = "fb-box";

      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "fb-pill";
      const dot = document.createElement("span");
      dot.className = "fb-dot";
      const text = document.createElement("span");
      text.textContent =
        target.label ||
        (target.fields && target.fields.length > 0
          ? `${target.collection} · ${target.fields.join(", ")}`
          : target.collection);
      pill.appendChild(dot);
      pill.appendChild(text);

      pill.addEventListener("click", (evt) => {
        evt.preventDefault();
        evt.stopPropagation();
        const current = boxByEl.get(el);
        if (current) triggerEdit(current.target);
      });

      box.appendChild(pill);
      shadow!.appendChild(box);
      boxByEl.set(el, { box, target });
      resizeObserver?.observe(el);
      updateBoxGeometry(el, box);
    });

    for (const [el, entry] of boxByEl.entries()) {
      if (!found.has(el)) {
        resizeObserver?.unobserve(el);
        entry.box.remove();
        boxByEl.delete(el);
      }
    }
  }

  function findClosestEditable(node: EventTarget | null): HTMLElement | null {
    if (!(node instanceof Element)) return null;
    const match = node.closest(`[${attrName}]`);
    return match instanceof HTMLElement ? match : null;
  }

  function onPointerMove(evt: PointerEvent) {
    if (paused || mode !== "edit" || !activeHostOrigin) return;
    const target = findClosestEditable(evt.target);
    if (target !== hoveredEl) {
      hoveredEl = target;
      scheduleLayout();
    }
  }

  function onClickCapture(evt: MouseEvent) {
    if (paused || mode !== "edit" || !activeHostOrigin) return;
    const el = findClosestEditable(evt.target);
    if (!el) return;
    const entry = boxByEl.get(el);
    if (!entry) return;
    evt.preventDefault();
    evt.stopPropagation();
    triggerEdit(entry.target);
  }

  function onScrollOrResize() {
    scheduleLayout();
  }

  function onMessage(evt: MessageEvent) {
    if (evt.source !== window.parent) return;
    if (!trustedOrigins.includes(evt.origin)) return;
    const data = evt.data as HostToClientMessage | null;
    if (!data || typeof data !== "object" || data.v !== VISUAL_EDITING_PROTOCOL_VERSION) return;

    if (data.type === "flatbase:init") {
      activeHostOrigin = evt.origin;
      mode = data.mode ?? "edit";
      options.onModeChange?.(mode);
      if (data.token) {
        options.onPreviewToken?.(data.token, data.expiresAt);
      }
      startObservers();
      syncElements();
    } else if (data.type === "flatbase:mode") {
      if (activeHostOrigin && evt.origin !== activeHostOrigin) return;
      mode = data.mode;
      hoveredEl = null;
      options.onModeChange?.(mode);
      syncElements();
    } else if (data.type === "flatbase:token-refresh") {
      if (activeHostOrigin && evt.origin !== activeHostOrigin) return;
      options.onPreviewToken?.(data.token, data.expiresAt);
    } else if (data.type === "flatbase:saved") {
      if (activeHostOrigin && evt.origin !== activeHostOrigin) return;
      options.onSaved?.({
        collection: data.collection,
        item: data.item,
        fields: data.fields,
      });
    }
  }

  function startObservers() {
    if (mutationObserver) return;
    mutationObserver = new MutationObserver(() => {
      syncElements();
    });
    mutationObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [attrName, "dir"],
    });

    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => scheduleLayout());
    }
  }

  // Track SPA route changes (pushState, replaceState, popstate)
  let lastPath = currentPath();
  function notifyNavigationIfChanged() {
    const nextPath = currentPath();
    if (nextPath !== lastPath) {
      lastPath = nextPath;
      postToHost({
        type: "flatbase:navigate",
        v: VISUAL_EDITING_PROTOCOL_VERSION,
        path: nextPath,
        dir: currentDir(),
      });
      syncElements();
    }
  }

  const origPushState = window.history.pushState.bind(window.history);
  const origReplaceState = window.history.replaceState.bind(window.history);

  window.history.pushState = function patchedPushState(...args) {
    origPushState(...args);
    notifyNavigationIfChanged();
  };
  window.history.replaceState = function patchedReplaceState(...args) {
    origReplaceState(...args);
    notifyNavigationIfChanged();
  };

  window.addEventListener("popstate", notifyNavigationIfChanged);
  window.addEventListener("message", onMessage);
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("click", onClickCapture, { capture: true });
  window.addEventListener("scroll", onScrollOrResize, { capture: true, passive: true });
  window.addEventListener("resize", onScrollOrResize, { passive: true });

  // Initiate handshake with trusted host origin(s)
  postToHost({
    type: "flatbase:hello",
    v: VISUAL_EDITING_PROTOCOL_VERSION,
    path: lastPath,
    dir: currentDir(),
  });

  return {
    setMode(nextMode: VisualEditMode) {
      mode = nextMode;
      hoveredEl = null;
      syncElements();
    },
    disable() {
      paused = true;
      hoveredEl = null;
      clearBoxes();
      return {
        enable() {
          if (destroyed) return;
          paused = false;
          syncElements();
        },
      };
    },
    remove() {
      if (destroyed) return;
      destroyed = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      clearBoxes();
      hostEl?.remove();
      hostEl = null;
      shadow = null;
      window.history.pushState = origPushState;
      window.history.replaceState = origReplaceState;
      window.removeEventListener("popstate", notifyNavigationIfChanged);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("click", onClickCapture, { capture: true });
      window.removeEventListener("scroll", onScrollOrResize, { capture: true });
      window.removeEventListener("resize", onScrollOrResize);
    },
  };
}
