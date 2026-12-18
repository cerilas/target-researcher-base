-- PostgreSQL Schema for TTO Researcher & Industry Consulting Platform

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS researchers (
  id SERIAL PRIMARY KEY,
  akbis_url TEXT NOT NULL UNIQUE,
  akbis_id TEXT,
  title TEXT,
  full_name TEXT NOT NULL DEFAULT 'Yükleniyor...',
  photo_url TEXT,
  university TEXT,
  faculty TEXT,
  department TEXT,
  basic_field TEXT,
  science_field TEXT,
  keywords JSONB NOT NULL DEFAULT '[]'::jsonb,
  email TEXT,
  phone TEXT,
  external_links JSONB NOT NULL DEFAULT '[]'::jsonb,
  stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  akbis_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  sync_status TEXT NOT NULL DEFAULT 'pending',
  sync_error TEXT,
  last_synced_at TIMESTAMPTZ,
  invite_token TEXT UNIQUE,
  invite_created_at TIMESTAMPTZ,
  invite_opened_at TIMESTAMPTZ,
  workflow_status TEXT NOT NULL DEFAULT 'scraped',
  ai_suggested_areas JSONB NOT NULL DEFAULT '[]'::jsonb,
  approved_consulting_areas JSONB NOT NULL DEFAULT '[]'::jsonb,
  professor_notes TEXT,
  approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_researchers_invite_token ON researchers(invite_token);
CREATE INDEX IF NOT EXISTS idx_researchers_workflow_status ON researchers(workflow_status);
CREATE INDEX IF NOT EXISTS idx_researchers_akbis_id ON researchers(akbis_id);

CREATE TABLE IF NOT EXISTS researcher_cvs (
  id SERIAL PRIMARY KEY,
  researcher_id INTEGER NOT NULL REFERENCES researchers(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  file_data BYTEA NOT NULL,
  extracted_text TEXT,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_researcher_cvs_researcher_id ON researcher_cvs(researcher_id, uploaded_at DESC);

CREATE TABLE IF NOT EXISTS sync_logs (
  id SERIAL PRIMARY KEY,
  researcher_id INTEGER REFERENCES researchers(id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL,
  status TEXT NOT NULL,
  message TEXT,
  items_summary JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sync_logs_created_at ON sync_logs(created_at DESC);
