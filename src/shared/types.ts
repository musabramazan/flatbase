export type FieldDataType =
  | "string"
  | "text"
  | "integer"
  | "float"
  | "boolean"
  | "datetime"
  | "json"
  | "unknown";

export type FieldInterfaceType =
  | "input"
  | "textarea"
  | "numeric"
  | "boolean"
  | "select-dropdown"
  | "datetime"
  | "json"
  | "select-dropdown-m2o"
  | "file"
  | "file-image";

export type FieldDisplayType =
  | "raw"
  | "formatted-value"
  | "badge"
  | "boolean"
  | "color"
  | "image"
  | "datetime"
  | "datetime-relative"
  | "link"
  | "json";

export interface FieldChoice {
  text: string;
  value: string;
}

export interface FieldValidation {
  format?: "email" | "url" | "uuid";
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  pattern?: string;
  enum?: Array<string | number>;
}

export interface ColumnSchema {
  name: string;
  sqlType: string;
  dataType: FieldDataType;
  nullable: boolean;
  defaultValue: string | null;
  isPrimaryKey: boolean;
  isAutoIncrement: boolean;
  isUnique: boolean;
  choices?: FieldChoice[];
}

export interface FieldMeta extends ColumnSchema {
  collection: string;
  interface: FieldInterfaceType;
  options: Record<string, unknown> | null;
  display: string | null;
  displayOptions: Record<string, unknown> | null;
  readonly: boolean;
  hidden: boolean;
  sort: number;
  width: "full" | "half";
  note: string | null;
  required: boolean;
  validation?: FieldValidation | null;
}

export interface RelationSchema {
  manyCollection: string;
  manyField: string;
  oneCollection: string;
  oneField: string | null;
  onePrimaryKey: string;
  onDelete: string;
  onUpdate: string;
  junctionField: string | null;
}

export interface CollectionSchema {
  collection: string;
  type: "table" | "view";
  isSystem: boolean;
  primaryKey: string | null;
  icon: string | null;
  note: string | null;
  displayTemplate: string | null;
  hidden: boolean;
  singleton: boolean;
  sort: number | null;
  publicWriteRateLimit?: number | null;
  requireTurnstile?: boolean;
  publicCacheTtl?: number;
  rowCount?: number;
  fields: FieldMeta[];
  relations: RelationSchema[];
}

export interface SchemaSnapshot {
  version: number;
  generatedAt: string;
  collections: Record<string, CollectionSchema>;
  relations: RelationSchema[];
}

export interface CmsTenant {
  id: string;
  slug: string;
  name: string;
  status: "active" | "suspended";
  quotas: Record<string, unknown>;
  metadata: Record<string, unknown>;
  user_count?: number;
  created_at: string;
  updated_at: string;
}

export interface AuthUser {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  role_id: string;
  role_name: string;
  admin_access: boolean;
  status: "active" | "suspended" | "invited";
  tenant_id?: string | null;
  tenant_slug?: string | null;
  tenant_status?: "active" | "suspended" | null;
  /** True when an admin/server key scoped itself via X-Flatbase-Tenant (or legacy X-Yunus-Tenant) header. */
  scoped_tenant?: boolean;
}

export type StudioThemeId = "paper" | "obsidian" | "midnight" | "moss" | "mist";
export type StudioThemePreference = "system" | StudioThemeId;

export interface AuthStatusResponse {
  initialized: boolean;
  projectName: string;
  defaultTheme?: StudioThemePreference;
}

export interface AuthSessionResponse {
  access_token: string;
  expires: number;
  user: AuthUser;
}

export interface ListItemsResponse<T = Record<string, unknown>> {
  data: T[];
  meta: {
    total_count: number;
    filter_count: number;
    limit: number;
    offset: number;
  };
}

export interface ItemResponse<T = Record<string, unknown>> {
  data: T;
}

export interface ApiErrorItem {
  message: string;
  extensions: {
    code: string;
  };
}

export interface ApiErrorResponse {
  errors: ApiErrorItem[];
}

export type FilterOperator =
  | "_eq"
  | "_neq"
  | "_lt"
  | "_lte"
  | "_gt"
  | "_gte"
  | "_in"
  | "_nin"
  | "_null"
  | "_nnull"
  | "_empty"
  | "_nempty"
  | "_contains"
  | "_ncontains"
  | "_icontains"
  | "_starts_with"
  | "_ends_with"
  | "_between"
  | "_nbetween";

export interface FilterRule {
  _and?: FilterRule[];
  _or?: FilterRule[];
  [fieldOrRelation: string]: unknown;
}

export interface AggregateQuery {
  count?: string | string[];
  countDistinct?: string | string[];
  sum?: string | string[];
  avg?: string | string[];
  min?: string | string[];
  max?: string | string[];
}

export type CrudAction = "create" | "read" | "update" | "delete";

export interface CmsRole {
  id: string;
  name: string;
  icon: string | null;
  description: string | null;
  admin_access: boolean;
  policy_ids: string[];
  user_count?: number;
  created_at: string;
}

export interface CmsPolicy {
  id: string;
  name: string;
  admin_access: boolean;
  app_access: boolean;
  description: string | null;
  created_at: string;
}

export interface CmsPermission {
  id: string;
  policy_id: string;
  collection: string;
  action: CrudAction;
  permissions: FilterRule | null;
  validation: FilterRule | null;
  presets: Record<string, unknown> | null;
  fields: string[] | null;
}

export interface CmsUserRecord {
  id: string;
  email: string;
  first_name: string | null;
  last_name: string | null;
  role_id: string;
  role_name: string;
  admin_access: boolean;
  status: "active" | "suspended" | "invited";
  tenant_id?: string | null;
  tenant_name?: string | null;
  has_token: boolean;
  last_access: string | null;
  created_at: string;
}

export type SupportedSqlType = "TEXT" | "INTEGER" | "REAL" | "BOOLEAN";

export interface ForeignKeyInput {
  table: string;
  column?: string;
  onDelete?: "CASCADE" | "SET NULL" | "RESTRICT" | "NO ACTION";
}

export interface CreateFieldInput {
  field: string;
  sqlType: SupportedSqlType;
  nullable?: boolean;
  defaultValue?: string | null;
  isUnique?: boolean;
  choices?: string[];
  foreignKey?: ForeignKeyInput | null;
  interface?: FieldInterfaceType | null;
  display?: FieldDisplayType | null;
  note?: string | null;
  readonly?: boolean;
  hidden?: boolean;
  required?: boolean;
  validation?: FieldValidation | null;
}

export interface UpdateFieldInput {
  newName?: string;
  sqlType?: SupportedSqlType;
  nullable?: boolean;
  defaultValue?: string | null;
  isUnique?: boolean;
  choices?: string[] | null;
  choiceRemap?: Record<string, string>;
  foreignKey?: ForeignKeyInput | null;
  interface?: FieldInterfaceType | null;
  display?: FieldDisplayType | null;
  note?: string | null;
  readonly?: boolean;
  hidden?: boolean;
  required?: boolean;
  validation?: FieldValidation | null;
}

export interface CreateCollectionInput {
  collection: string;
  primaryKeyType: "autoincrement" | "uuid";
  note?: string | null;
  displayTemplate?: string | null;
  icon?: string | null;
  hidden?: boolean;
  singleton?: boolean;
  sort?: number | null;
  includeStatus?: boolean;
  includeTimestamps?: boolean;
  publicWriteRateLimit?: number | null;
  requireTurnstile?: boolean;
  publicCacheTtl?: number;
  ifNotExists?: boolean;
  fields?: CreateFieldInput[];
}

export interface UpdateCollectionInput {
  note?: string | null;
  displayTemplate?: string | null;
  icon?: string | null;
  hidden?: boolean;
  singleton?: boolean;
  sort?: number | null;
  publicWriteRateLimit?: number | null;
  requireTurnstile?: boolean;
  publicCacheTtl?: number;
}

export interface PortableFieldSnapshot {
  field: string;
  sqlType: string;
  nullable: boolean;
  defaultValue: string | null;
  isPrimaryKey: boolean;
  isAutoIncrement: boolean;
  isUnique: boolean;
  choices?: string[];
  foreignKey?: {
    table: string;
    column: string;
    onDelete: string;
  } | null;
}

export interface PortableCollectionSnapshot {
  collection: string;
  note: string | null;
  displayTemplate: string | null;
  icon: string | null;
  fields: PortableFieldSnapshot[];
}

export interface PortableSchemaSnapshot {
  version: number;
  exportedAt: string;
  collections: PortableCollectionSnapshot[];
}

export interface SchemaDiffResult {
  collectionsToCreate: string[];
  collectionsToDrop: string[];
  fieldsToAdd: Array<{ collection: string; field: string; sqlType: string }>;
  fieldsToDrop: Array<{ collection: string; field: string }>;
  sqlPreview: string[];
}

export interface SqlQueryResponse {
  columns: string[];
  rows: Record<string, unknown>[];
  meta: {
    durationMs: number;
    rowsRead: number;
    rowsWritten: number;
    changes: number;
    lastRowId: number | null;
    schemaRefreshed: boolean;
  };
}

export interface VisualEditorQuickDrawer {
  label: string;
  collection: string;
  /** Fixed/singleton record ID, or omit to bind to the currently active page record. */
  item?: string;
  fields?: string[];
}

export interface VisualEditorLocale {
  code: string;
  label: string;
  dir?: "ltr" | "rtl";
  /** How the locale is applied to the preview URL (defaults to "query" -> ?lang=<code>). */
  mode?: "query" | "pathPrefix";
  /** Query parameter name when mode === "query" (defaults to "lang"). */
  param?: string;
}

export interface VisualEditorSiteConfig {
  id: string;
  name: string;
  previewUrl: string;
  allowedOrigins: string[];
  pages?: {
    collection: string;
    pathField: string;
    titleField?: string;
    statusField?: string;
  };
  quickDrawers?: VisualEditorQuickDrawer[];
  locales?: VisualEditorLocale[];
}

export interface CmsFolder {
  id: string;
  name: string;
  parent: string | null;
  tenant_id?: string | null;
  created_at: string;
}

export interface CmsFile {
  id: string;
  storage_key: string;
  filename_download: string;
  title: string | null;
  type: string;
  filesize: number;
  folder: string | null;
  description: string | null;
  tags: string[];
  tenant_id?: string | null;
  visibility?: "public" | "private";
  duration_sec?: number | null;
  width?: number | null;
  height?: number | null;
  fps?: number | null;
  poster_file_id?: string | null;
  uploaded_by: string | null;
  uploaded_on: string;
  modified_on: string;
  url: string;
  /** Short-lived signed URL returned to authorized callers for private asset thumbnails/previews. */
  preview_url?: string;
}

export type ActivityAction = "create" | "update" | "delete" | "login" | "upload" | "ddl";

export interface CmsActivityEntry {
  id: string;
  action: ActivityAction;
  collection: string;
  item: string | null;
  actor_id: string | null;
  actor_email: string | null;
  comment: string | null;
  payload: Record<string, unknown> | null;
  timestamp: string;
}

export type WebhookAction = "create" | "update" | "delete" | "upload" | "ddl";
export type WebhookMethod = "POST" | "PUT" | "PATCH";

export interface CmsWebhook {
  id: string;
  tenant_id?: string | null;
  name: string;
  url: string;
  method: WebhookMethod;
  status: "active" | "inactive";
  collections: string[];
  actions: WebhookAction[];
  headers: Record<string, string>;
  has_secret: boolean;
  created_at: string;
  updated_at: string;
}

export type ApiKeyType = "secret" | "publishable";

export interface CmsEnvSecret {
  id: string;
  tenant_id: string | null;
  name: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CmsWebhookDelivery {
  id: string;
  webhook_id: string;
  event: string;
  collection: string;
  item: string | null;
  request_url: string;
  response_status: number | null;
  duration_ms: number;
  success: boolean;
  error: string | null;
  response_body: string | null;
  created_at: string;
}

export interface CmsSettings {
  project_name: string;
  default_theme: StudioThemePreference;
  schema_version: number;
  updated_at: string;
}

export interface CmsRevision {
  id: string;
  collection: string;
  item: string;
  version: number;
  action: "create" | "update" | "restore";
  data: Record<string, unknown>;
  delta: Record<string, unknown> | null;
  actor_id: string | null;
  actor_email: string | null;
  created_at: string;
}

