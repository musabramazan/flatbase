-- Flatbase Visual Editing: nullable global visual_editor_sites JSON config on _cms_settings
-- (Multi-tenant deployments store per-tenant configs in _cms_tenants.metadata.visual_editor_sites)

ALTER TABLE _cms_settings ADD COLUMN visual_editor_sites TEXT;
