export { apply, type ApplyOptions, type VisualEditingHandle } from "./client.js";
export {
  createVisualEditorHost,
  type VisualEditorHostHandle,
  type VisualEditorHostOptions,
} from "./host.js";
export {
  normalizeOrigins,
  parseAttr,
  setAttr,
  VISUAL_EDITING_PROTOCOL_VERSION,
  type ClientToHostMessage,
  type HostToClientMessage,
  type VisualEditMode,
  type VisualEditTarget,
  type VisualSavedDetail,
} from "./protocol.js";
