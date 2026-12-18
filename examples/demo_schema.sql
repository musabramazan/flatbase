-- Realistic relational demo tables (pure user SQLite tables, zero CMS-required columns)

CREATE TABLE IF NOT EXISTS authors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  bio TEXT,
  avatar_url TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  excerpt TEXT,
  body TEXT,
  author_id INTEGER REFERENCES authors(id) ON DELETE SET NULL,
  published_at TEXT,
  views INTEGER NOT NULL DEFAULT 0,
  featured INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  slug TEXT NOT NULL UNIQUE,
  color TEXT DEFAULT '#6366f1'
);

CREATE TABLE IF NOT EXISTS posts_tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  UNIQUE(post_id, tag_id)
);

-- Demo seed data
INSERT OR IGNORE INTO authors (id, name, email, bio, avatar_url, active)
VALUES
  (1, 'Amina Patel', 'amina@example.dev', 'Distributed systems engineer writing about edge runtimes and SQLite.', 'https://api.dicebear.com/9.x/initials/svg?seed=AP', 1),
  (2, 'Lucas Meyer', 'lucas@example.dev', 'Product designer exploring calm software and schema-driven UI.', 'https://api.dicebear.com/9.x/initials/svg?seed=LM', 1),
  (3, 'Sora Takahashi', 'sora@example.dev', 'Developer advocate focused on Cloudflare Workers and API ergonomics.', 'https://api.dicebear.com/9.x/initials/svg?seed=ST', 0);

INSERT OR IGNORE INTO posts (id, title, slug, status, excerpt, body, author_id, published_at, views, featured)
VALUES
  (1, 'Why Edge SQLite Changes Headless CMS Architecture', 'edge-sqlite-headless-cms', 'published', 'Moving your relational database to the edge removes entire layers of caching.', 'Running a headless CMS directly on Cloudflare Workers and D1 eliminates connection pool bottlenecks and lets schema introspection happen right next to your data.', 1, '2026-12-01T10:00:00Z', 1420, 1),
  (2, 'Designing Calm Data Studios with Reka UI', 'calm-data-studios-reka-ui', 'published', 'Accessible primitives let small teams build dense, keyboard-friendly data grids.', 'When building an internal studio or CMS, table density, predictable focus management, and crisp typography matter far more than flashy animations.', 2, '2026-12-05T14:30:00Z', 875, 0),
  (3, 'Safe Live DDL Patterns on SQLite and D1', 'safe-live-ddl-sqlite-d1', 'draft', 'Understanding what ALTER TABLE supports natively and when to rebuild tables.', 'SQLite supports ADD COLUMN, RENAME COLUMN, and DROP COLUMN directly, while type or constraint changes require a guarded table-rebuild batch.', 1, NULL, 12, 0),
  (4, 'Zero-Cold-Start API Tokens with WebCrypto', 'zero-cold-start-api-tokens', 'published', 'Using PBKDF2-SHA256, HMAC JWTs, and SHA-256 static tokens natively in workerd.', 'Standard WebCrypto primitives give Workers everything needed for secure authentication without shipping heavy native dependencies.', 3, '2026-12-10T09:15:00Z', 630, 1),
  (5, 'Content Modeling Notes for Q1 Launch', 'content-modeling-q1-launch', 'archived', 'Internal checklist for migrating legacy marketing pages into D1 collections.', 'Legacy markdown pages have been migrated into structured collections with explicit author and tag relations.', 2, '2026-11-20T16:00:00Z', 210, 0);

INSERT OR IGNORE INTO tags (id, name, slug, color)
VALUES
  (1, 'Cloudflare', 'cloudflare', '#f97316'),
  (2, 'SQLite', 'sqlite', '#0ea5e9'),
  (3, 'Architecture', 'architecture', '#6366f1'),
  (4, 'Design', 'design', '#10b981');

INSERT OR IGNORE INTO posts_tags (post_id, tag_id)
VALUES
  (1, 1),
  (1, 2),
  (1, 3),
  (2, 4),
  (3, 2),
  (3, 3),
  (4, 1);

-- Optional presentation metadata layering on top of user tables
INSERT OR IGNORE INTO _cms_collections (collection, icon, note, display_template, sort)
VALUES
  ('posts', 'file-text', 'Editorial articles and drafts', '{{title}}', 1),
  ('authors', 'users', 'Writers and contributors', '{{name}}', 2),
  ('tags', 'tag', 'Topic taxonomy tags', '{{name}}', 3),
  ('posts_tags', 'link', 'Post-to-tag junction table', '{{post_id}} → {{tag_id}}', 4);
