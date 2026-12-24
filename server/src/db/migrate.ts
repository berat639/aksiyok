import { integrationDDL } from '../integrations/managed/schema'
import { treatmentPlanningDDL } from './treatment-planning-schema'
import { dynamicTablesDDL } from './dynamic-tables-schema'
import { subscriptionDDL } from '../services/subscriptions'
/**
 * Database migration — raw SQL CREATE TABLE IF NOT EXISTS.
 * No generated files needed. Safe to run multiple times.
 */
import postgres from 'postgres'
import { businessLabel, BUSINESS_SUFFIX } from '../../../client/lib/business-address'
import { businessAddressError } from '../tenancy/hostname'
import { readFileSync } from 'node:fs'

const DATABASE_URL = process.env.DATABASE_URL
if (!DATABASE_URL) {
  console.error('[Migration] DATABASE_URL tanımlı değil')
  process.exit(1)
}

const sql = postgres(DATABASE_URL, { max: 1 })

async function runMigrations() {
  console.log('[Migration] Başlıyor...')

  await sql`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`
  await sql`CREATE EXTENSION IF NOT EXISTS vector`

  await sql`
    CREATE TABLE IF NOT EXISTS accounts (
      id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name                    TEXT NOT NULL,
      credentials             TEXT NOT NULL,
      project_id              TEXT NOT NULL,
      location                TEXT NOT NULL DEFAULT 'europe-west1',
      is_active               BOOLEAN DEFAULT true,
      priority                INTEGER DEFAULT 0,
      daily_token_limit       BIGINT DEFAULT 1000000,
      monthly_token_limit     BIGINT DEFAULT 30000000,
      max_concurrent_sessions INTEGER DEFAULT 20,
      created_at              TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS account_usage (
      account_id          UUID REFERENCES accounts(id),
      date                DATE NOT NULL,
      prompt_tokens       BIGINT DEFAULT 0,
      response_tokens     BIGINT DEFAULT 0,
      total_tokens        BIGINT DEFAULT 0,
      session_count       INTEGER DEFAULT 0,
      concurrent_sessions INTEGER DEFAULT 0,
      PRIMARY KEY (account_id, date)
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS sessions (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      account_id   UUID REFERENCES accounts(id),
      started_at   TIMESTAMPTZ DEFAULT now(),
      ended_at     TIMESTAMPTZ,
      total_tokens BIGINT DEFAULT 0,
      status       TEXT DEFAULT 'active'
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS appointments (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      created_at       TIMESTAMPTZ DEFAULT now(),
      customer_name    TEXT NOT NULL,
      phone            TEXT NOT NULL,
      type             TEXT NOT NULL,
      vehicle_info     TEXT,
      issue_or_request TEXT,
      date             TEXT NOT NULL,
      time             TEXT NOT NULL
    )
  `

  await sql`
    ALTER TABLE appointments
    ADD COLUMN IF NOT EXISTS session_id TEXT
  `
  // If the column existed previously as UUID, drop FK and convert to TEXT (idempotent)
  await sql`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'appointments' AND column_name = 'session_id'
          AND udt_name = 'uuid'
      ) THEN
        ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_session_id_sessions_id_fk;
        ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_session_id_fkey;
        ALTER TABLE appointments ALTER COLUMN session_id TYPE TEXT USING session_id::text;
      END IF;
    END $$
  `

  await sql`
    ALTER TABLE appointments
    ADD COLUMN IF NOT EXISTS calendar_event_id TEXT
  `

  await sql`
    ALTER TABLE appointments
    ADD COLUMN IF NOT EXISTS discount_requested BOOLEAN DEFAULT false
  `

  await sql`
    ALTER TABLE appointments
    ADD COLUMN IF NOT EXISTS notes TEXT
  `

  await sql`
    ALTER TABLE appointments
    ADD COLUMN IF NOT EXISTS extra_fields TEXT
  `

  // Retire the obsolete ATA HSYS integration identifier from databases created
  // by earlier schema revisions. Safe when the legacy column is absent.
  await sql`ALTER TABLE appointments DROP COLUMN IF EXISTS ata_hsys_id`

  // Preserve the legacy field and restore it if an older schema lacks it.
  await sql`ALTER TABLE appointments ADD COLUMN IF NOT EXISTS vehicle_info TEXT`

  // Generic JSONB data column for flow-based appointments
  await sql`
    ALTER TABLE appointments
    ADD COLUMN IF NOT EXISTS data JSONB NOT NULL DEFAULT '{}'::jsonb
  `

  // Make legacy columns optional (for new flow-based appointments)
  await sql`
    ALTER TABLE appointments ALTER COLUMN customer_name SET DEFAULT ''
  `
  await sql`
    ALTER TABLE appointments ALTER COLUMN phone SET DEFAULT ''
  `
  await sql`
    ALTER TABLE appointments ALTER COLUMN type SET DEFAULT ''
  `
  await sql`
    ALTER TABLE appointments ALTER COLUMN date SET DEFAULT ''
  `
  await sql`
    ALTER TABLE appointments ALTER COLUMN time SET DEFAULT ''
  `

  await sql`
    CREATE TABLE IF NOT EXISTS conversation_flows (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name       TEXT NOT NULL DEFAULT 'main',
      nodes      JSONB NOT NULL DEFAULT '[]'::jsonb,
      edges      JSONB NOT NULL DEFAULT '[]'::jsonb,
      is_active  BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`ALTER TABLE conversation_flows ADD COLUMN IF NOT EXISTS direction TEXT NOT NULL DEFAULT 'inbound'`

  // Normalize field names emitted by retired Flow Builder versions. This keeps
  // saved graphs intact while removing stale aliases from every clinic's flow.
  await sql`
    UPDATE conversation_flows
    SET nodes = (
      SELECT COALESCE(jsonb_agg(
        CASE
          WHEN node->>'type' = 'FIELD' AND node->'data'->>'fieldName' IN ('ad_soyad', 'hasta_adi', 'hastaadisoyadi', 'hastaAdiSoyadi')
            THEN jsonb_set(node, '{data,fieldName}', '"musteri_adi"'::jsonb, true)
          WHEN node->>'type' = 'FIELD' AND node->'data'->>'fieldName' IN ('hastatelefonu', 'hastaTelefonu')
            THEN jsonb_set(node, '{data,fieldName}', '"telefon"'::jsonb, true)
          WHEN node->>'type' = 'FIELD' AND node->'data'->>'fieldName' IN ('hastasikayeti', 'hastaSikayeti')
            THEN jsonb_set(node, '{data,fieldName}', '"sikayet"'::jsonb, true)
          WHEN node->>'type' = 'FIELD' AND node->'data'->>'fieldName' IN ('randevutarihi', 'randevuTarihi')
            THEN jsonb_set(node, '{data,fieldName}', '"tarih"'::jsonb, true)
          WHEN node->>'type' = 'FIELD' AND node->'data'->>'fieldName' IN ('randevusaati', 'randevuSaati')
            THEN jsonb_set(node, '{data,fieldName}', '"saat"'::jsonb, true)
          WHEN node->>'type' = 'CONDITION' AND node->'data'->>'conditionField' = 'is_registered'
            THEN jsonb_set(node, '{data,conditionField}', '"kayitli"'::jsonb, true)
          ELSE node
        END
        ORDER BY ordinal
      ), '[]'::jsonb)
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(nodes) = 'array' THEN nodes ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS flow_node(node, ordinal)
    ), updated_at = NOW()
    WHERE nodes::text ~ '(ad_soyad|hasta_adi|hastaadi|hastaTelefonu|hastatelefonu|hastaSikayeti|hastasikayeti|randevuTarihi|randevutarihi|randevuSaati|randevusaati|is_registered)'
  `

  await sql`
    CREATE TABLE IF NOT EXISTS business_settings (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `

  // ── Knowledge: document + chunk model with vector(768) embedding ────────
  await sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`.catch(() => {})

  // Recreate knowledge_documents in single-doc shape (idempotent on fresh DB).
  // For existing DBs with the old shape, we add missing columns and ignore
  // legacy ones (name/file_type/original_text/chunk_count remain harmless).
  await sql`
    CREATE TABLE IF NOT EXISTS knowledge_documents (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      category        TEXT NOT NULL DEFAULT 'genel',
      title           TEXT NOT NULL DEFAULT '',
      content         TEXT NOT NULL DEFAULT '',
      call_direction  TEXT NOT NULL DEFAULT 'both',
      active          BOOLEAN NOT NULL DEFAULT true,
      embedding       vector(768),
      embedding_model TEXT,
      embedding_dims  INTEGER,
      content_hash    TEXT,
      embedded_at     TIMESTAMPTZ,
      created_at      TIMESTAMPTZ DEFAULT now(),
      updated_at      TIMESTAMPTZ DEFAULT now()
    )
  `

  // Add columns for legacy databases that had different shape
  await sql`ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS category   TEXT NOT NULL DEFAULT 'genel'`
  await sql`ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS title      TEXT NOT NULL DEFAULT ''`
  await sql`ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS content    TEXT NOT NULL DEFAULT ''`
  await sql`ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS call_direction TEXT NOT NULL DEFAULT 'both'`
  await sql`ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS active     BOOLEAN NOT NULL DEFAULT true`
  await sql`ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS embedding  vector(768)`
  await sql`ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS embedding_model TEXT`
  await sql`ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS embedding_dims INTEGER`
  await sql`ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS content_hash TEXT`
  await sql`ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS embedded_at TIMESTAMPTZ`
  await sql`ALTER TABLE knowledge_documents ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now()`

  await sql`
    CREATE INDEX IF NOT EXISTS knowledge_documents_embedding_idx
      ON knowledge_documents USING hnsw (embedding vector_cosine_ops)
  `
  await sql`
    CREATE INDEX IF NOT EXISTS knowledge_documents_active_idx
      ON knowledge_documents (active)
  `

  // ── Recordings (metadata only — .wav files stay on disk) ───────────────
  await sql`
    CREATE TABLE IF NOT EXISTS recordings (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      session_id   TEXT,
      filename     TEXT NOT NULL,
      started_at   TIMESTAMPTZ NOT NULL,
      ended_at     TIMESTAMPTZ NOT NULL,
      duration_ms  BIGINT NOT NULL,
      size_bytes   BIGINT NOT NULL,
      created_at   TIMESTAMPTZ DEFAULT now()
    )
  `

  // Bump existing accounts still at old default (5) to new default (20)
  await sql`
    UPDATE accounts SET max_concurrent_sessions = 20
    WHERE max_concurrent_sessions = 5
  `

  // ── Knowledge Categories (dynamic, admin-managed) ─────────────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS knowledge_categories (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slug       TEXT NOT NULL UNIQUE,
      label      TEXT NOT NULL,
      icon       TEXT NOT NULL DEFAULT '📁',
      color      TEXT NOT NULL DEFAULT '#60a5fa',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `

  // Seed default categories if empty
  const catCount = await sql`SELECT COUNT(*)::int AS cnt FROM knowledge_categories`
  if ((catCount[0]?.cnt ?? 0) === 0) {
    await sql`
      INSERT INTO knowledge_categories (slug, label, icon, color, sort_order) VALUES
        ('genel',         'Genel',         '🌐', '#60a5fa', 0),
        ('hizmetler',     'Hizmetler',     '💼', '#38bdf8', 1),
        ('fiyatlandirma', 'Fiyatlandırma', '💳', '#8b5cf6', 2),
        ('kampanya',      'Kampanya',      '🎯', '#fb923c', 3),
        ('sss',           'SSS',           '❓', '#f59e0b', 4),
        ('musteri',       'Müşteri',       '👤', '#10b981', 5),
        ('randevu',       'Randevu',       '📅', '#3b82f6', 6)
      ON CONFLICT DO NOTHING
    `
    console.log('[Migration] Varsayılan kategoriler oluşturuldu')
  }

  // Retire legacy 'galeri' / 'gallery' category from existing databases
  await sql`
    UPDATE knowledge_documents
    SET category = 'genel', updated_at = now()
    WHERE LOWER(category) IN ('galeri', 'gallery')
  `.catch(() => {})
  await sql`
    DELETE FROM knowledge_categories
    WHERE LOWER(slug) IN ('galeri', 'gallery') OR LOWER(label) IN ('galeri', 'gallery')
  `.catch(() => {})

  // ── VIP Assistants & Personal Assistant Numbers ───────────────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS vip_assistants (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      phone            TEXT NOT NULL UNIQUE,
      contact_name     TEXT,
      greeting         TEXT NOT NULL DEFAULT 'Merhaba! Ben yapay zeka asistanınızım, hoş geldiniz! Nasıl yardımcı olabilirim?',
      custom_prompt    TEXT,
      grounding_enabled BOOLEAN NOT NULL DEFAULT true,
      active           BOOLEAN NOT NULL DEFAULT true,
      created_at       TIMESTAMPTZ DEFAULT now(),
      updated_at       TIMESTAMPTZ DEFAULT now()
    )
  `

  // ── Dental Clinic Tables ───────────────────────────────────────────────────
  // doctors table removed — hekim users serve as doctors now

  await sql`
    CREATE TABLE IF NOT EXISTS clinics (
      id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name              TEXT NOT NULL,
      business_template TEXT NOT NULL DEFAULT 'general',
      netgsm_usercode   TEXT,
      netgsm_password   TEXT,
      sms_sender_id     TEXT,
      is_active         BOOLEAN NOT NULL DEFAULT true,
      created_at        TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS flow_sessions (
      id UUID PRIMARY KEY,
      clinic_id UUID NOT NULL REFERENCES clinics(id),
      direction TEXT NOT NULL,
      channel TEXT NOT NULL,
      flow_id UUID REFERENCES conversation_flows(id),
      status TEXT NOT NULL DEFAULT 'active',
      revision INTEGER NOT NULL DEFAULT 0,
      state JSONB NOT NULL DEFAULT '{}'::jsonb,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS flow_sessions_expiry_idx ON flow_sessions (expires_at)`

  await sql`
    CREATE TABLE IF NOT EXISTS notification_templates (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id  UUID REFERENCES clinics(id),
      type       TEXT NOT NULL,
      name       TEXT NOT NULL,
      content    TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS patients (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name       TEXT NOT NULL,
      phone      TEXT,
      balance    INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `

  // ── RBAC Tables ────────────────────────────────────────────────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS users (
      id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      email         TEXT NOT NULL UNIQUE,
      phone         TEXT,
      password_hash TEXT NOT NULL,
      name          TEXT NOT NULL,
      avatar        TEXT,
      role          TEXT NOT NULL DEFAULT 'calisan',
      specialty     TEXT,
      color         TEXT,
      active        BOOLEAN NOT NULL DEFAULT true,
      last_login_at TIMESTAMPTZ,
      created_at    TIMESTAMPTZ DEFAULT now(),
      updated_at    TIMESTAMPTZ DEFAULT now()
    )
  `

  // Drop legacy doctor_id column if exists
  await sql`ALTER TABLE users DROP COLUMN IF EXISTS doctor_id`
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS specialty TEXT`
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS color TEXT`

  await sql`
    CREATE TABLE IF NOT EXISTS dental_appointments (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id UUID NOT NULL REFERENCES patients(id),
      doctor_id  UUID REFERENCES users(id),
      title      TEXT NOT NULL,
      start_time TIMESTAMPTZ NOT NULL,
      end_time   TIMESTAMPTZ NOT NULL,
      status     TEXT NOT NULL DEFAULT 'scheduled',
      type       TEXT NOT NULL DEFAULT 'general',
      notes      TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS treatment_plans (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id     UUID NOT NULL REFERENCES patients(id),
      procedure_name TEXT NOT NULL,
      tooth_number   TEXT,
      indication     TEXT,
      cost           INTEGER NOT NULL DEFAULT 0,
      status         TEXT NOT NULL DEFAULT 'planned',
      created_at     TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS patient_payments (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id UUID NOT NULL REFERENCES patients(id),
      date       TEXT NOT NULL,
      amount     INTEGER NOT NULL,
      method     TEXT NOT NULL DEFAULT 'Nakit',
      notes      TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS completed_works (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id  UUID NOT NULL REFERENCES patients(id),
      doctor_id   UUID NOT NULL REFERENCES users(id),
      date        TEXT NOT NULL,
      description TEXT NOT NULL,
      created_at  TIMESTAMPTZ DEFAULT now()
    )
  `

  // doctors table removed — seeding hekim users happens via seed-users script



  await sql`
    CREATE TABLE IF NOT EXISTS user_sessions (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id    UUID NOT NULL REFERENCES users(id),
      token_jti  TEXT NOT NULL UNIQUE,
      ip_address TEXT,
      user_agent TEXT,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS shifts (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id    UUID NOT NULL REFERENCES users(id),
      date       TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time   TEXT NOT NULL,
      shift_type TEXT NOT NULL DEFAULT 'tam',
      notes      TEXT,
      created_by UUID REFERENCES users(id),
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS shift_swap_requests (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      requester_id    UUID NOT NULL REFERENCES users(id),
      target_id       UUID NOT NULL REFERENCES users(id),
      shift_id        UUID NOT NULL REFERENCES shifts(id),
      target_shift_id UUID REFERENCES shifts(id),
      status          TEXT NOT NULL DEFAULT 'pending',
      reason          TEXT,
      reviewed_by     UUID REFERENCES users(id),
      created_at      TIMESTAMPTZ DEFAULT now(),
      reviewed_at     TIMESTAMPTZ
    )
  `

  // ── Reversible staff shift planning ──────────────────────────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS shift_plan_operations (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      request_id TEXT NOT NULL,
      created_by UUID REFERENCES users(id),
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (clinic_id, request_id)
    )
  `
  await sql`
    CREATE TABLE IF NOT EXISTS shift_plan_operation_items (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      operation_id UUID NOT NULL REFERENCES shift_plan_operations(id) ON DELETE CASCADE,
      shift_id UUID REFERENCES shifts(id),
      action TEXT NOT NULL,
      before_state JSONB,
      after_state JSONB NOT NULL
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS shift_plan_operations_clinic_created_idx ON shift_plan_operations(clinic_id, created_at DESC)`

  await sql`
    CREATE TABLE IF NOT EXISTS notifications (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id    UUID NOT NULL REFERENCES users(id),
      type       TEXT NOT NULL,
      title      TEXT NOT NULL,
      body       TEXT,
      link       TEXT,
      read       BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS audit_log (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id     UUID REFERENCES users(id),
      action      TEXT NOT NULL,
      target_type TEXT,
      target_id   TEXT,
      metadata    JSONB DEFAULT '{}'::jsonb,
      ip_address  TEXT,
      created_at  TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS expenses (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      category   TEXT NOT NULL DEFAULT 'malzeme',
      item_name  TEXT NOT NULL,
      quantity   INTEGER NOT NULL DEFAULT 1,
      unit_cost  INTEGER NOT NULL DEFAULT 0,
      total_cost INTEGER NOT NULL DEFAULT 0,
      entered_by UUID REFERENCES users(id),
      notes      TEXT,
      date       TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS inventory_items (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name             TEXT NOT NULL,
      category         TEXT NOT NULL DEFAULT 'genel',
      quantity         INTEGER NOT NULL DEFAULT 0,
      min_threshold    INTEGER NOT NULL DEFAULT 5,
      unit             TEXT NOT NULL DEFAULT 'adet',
      cost_per_unit    INTEGER NOT NULL DEFAULT 0,
      last_restocked_at TIMESTAMPTZ,
      created_at       TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS device_maintenances (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      device_name      TEXT NOT NULL,
      maintenance_type TEXT NOT NULL,
      scheduled_date   TEXT NOT NULL,
      completed_date   TEXT,
      notes            TEXT,
      status           TEXT NOT NULL DEFAULT 'scheduled',
      created_at       TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS waiting_list (
      id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id           UUID NOT NULL REFERENCES patients(id),
      preferred_doctor_id  UUID REFERENCES users(id),
      preferred_date       TEXT,
      preferred_time_range TEXT,
      notes                TEXT,
      status               TEXT NOT NULL DEFAULT 'waiting',
      notified_at          TIMESTAMPTZ,
      created_at           TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS attendance (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id     UUID NOT NULL REFERENCES users(id),
      date        TEXT NOT NULL,
      clock_in    TIMESTAMPTZ,
      clock_out   TIMESTAMPTZ,
      total_hours INTEGER,
      notes       TEXT,
      created_at  TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS tooth_records (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id   UUID NOT NULL REFERENCES patients(id),
      tooth_number INTEGER NOT NULL,
      surface      TEXT,
      condition    TEXT NOT NULL DEFAULT 'healthy',
      treatment_id UUID REFERENCES treatment_plans(id),
      notes        TEXT,
      recorded_by  UUID REFERENCES users(id),
      date         TEXT NOT NULL,
      created_at   TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS procedure_templates (
      id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      doctor_id            UUID REFERENCES users(id),
      name                 TEXT NOT NULL,
      default_duration_min INTEGER NOT NULL DEFAULT 30,
      default_cost         INTEGER NOT NULL DEFAULT 0,
      tooth_surfaces       TEXT,
      category             TEXT NOT NULL DEFAULT 'genel',
      created_at           TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS consultations (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      from_doctor_id UUID NOT NULL REFERENCES users(id),
      to_doctor_id   UUID NOT NULL REFERENCES users(id),
      patient_id     UUID NOT NULL REFERENCES patients(id),
      notes          TEXT,
      status         TEXT NOT NULL DEFAULT 'pending',
      created_at     TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS doctor_notes (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      doctor_id  UUID NOT NULL REFERENCES users(id),
      patient_id UUID NOT NULL REFERENCES patients(id),
      content    TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS patient_anamnesis (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id UUID NOT NULL REFERENCES patients(id),
      form_data  JSONB NOT NULL DEFAULT '{}'::jsonb,
      filled_by  UUID REFERENCES users(id),
      filled_at  TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS doctor_availability (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      doctor_id   UUID NOT NULL REFERENCES users(id),
      day_of_week INTEGER NOT NULL,
      start_time  TEXT NOT NULL,
      end_time    TEXT NOT NULL,
      is_active   BOOLEAN NOT NULL DEFAULT true
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS calendar_blocks (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      doctor_id  UUID NOT NULL REFERENCES users(id),
      date       TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time   TEXT NOT NULL,
      reason     TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS material_usages (
      id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      doctor_id         UUID NOT NULL REFERENCES users(id),
      patient_id        UUID REFERENCES patients(id),
      appointment_id    UUID REFERENCES dental_appointments(id),
      inventory_item_id UUID NOT NULL REFERENCES inventory_items(id),
      quantity          INTEGER NOT NULL DEFAULT 1,
      date              TEXT NOT NULL,
      created_at        TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS installment_plans (
      id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id        UUID NOT NULL REFERENCES patients(id),
      total_amount      INTEGER NOT NULL,
      installment_count INTEGER NOT NULL,
      paid_count        INTEGER NOT NULL DEFAULT 0,
      installments      JSONB NOT NULL DEFAULT '[]'::jsonb,
      status            TEXT NOT NULL DEFAULT 'active',
      created_at        TIMESTAMPTZ DEFAULT now()
    )
  `

  await sql`
    CREATE TABLE IF NOT EXISTS revenue_targets (
      id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      month         INTEGER NOT NULL,
      year          INTEGER NOT NULL,
      target_amount INTEGER NOT NULL,
      created_at    TIMESTAMPTZ DEFAULT now()
    )
  `

  // Extend patients table
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id)`
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS birth_date TEXT`
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS birth_year INTEGER`
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS email TEXT`
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS gender TEXT`
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS tc_identity TEXT`
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS address TEXT`
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS allergies TEXT[] DEFAULT '{}'`
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS medications TEXT[] DEFAULT '{}'`

  // Extend treatment_plans for builder steps
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id)`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS is_periodic BOOLEAN NOT NULL DEFAULT false`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS period_days INTEGER`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS next_notification_date TEXT`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS notify_patient BOOLEAN NOT NULL DEFAULT false`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS notification_type TEXT DEFAULT 'sms'`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS notification_sent_at TIMESTAMPTZ`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS steps JSONB DEFAULT '[]'::jsonb`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS total_cost INTEGER DEFAULT 0`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS completed_steps INTEGER DEFAULT 0`

  // Extend dental_appointments: allow nullable doctor_id (already nullable in schema)
  await sql`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'dental_appointments' AND column_name = 'doctor_id'
          AND is_nullable = 'NO'
      ) THEN
        ALTER TABLE dental_appointments ALTER COLUMN doctor_id DROP NOT NULL;
      END IF;
    END $$
  `
  
  // Fix foreign key constraint for doctor_id (it was referencing the removed 'doctors' table)
  await sql`UPDATE dental_appointments SET doctor_id = NULL WHERE doctor_id NOT IN (SELECT id FROM users)`
  await sql`ALTER TABLE dental_appointments DROP CONSTRAINT IF EXISTS dental_appointments_doctor_id_fkey`
  await sql`ALTER TABLE dental_appointments ADD CONSTRAINT dental_appointments_doctor_id_fkey FOREIGN KEY (doctor_id) REFERENCES users(id)`

  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS time_confirmed BOOLEAN NOT NULL DEFAULT true`
  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS complaint TEXT`
  // AI intake review fields.  All changes are deliberately repeatable so an
  // interrupted Dokploy deploy can heal itself on the next startup.
  await sql`ALTER TABLE dental_appointments ALTER COLUMN patient_id DROP NOT NULL`
  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS intake_source TEXT`
  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS intake_patient_name TEXT`
  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS intake_patient_phone TEXT`
  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS review_status TEXT`
  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES users(id)`
  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ`
  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS rejection_reason TEXT`
  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now()`
  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true`
  // The tenant backfill below also adds this column for legacy tables, but
  // appointment indexes need it before that step on a fresh database.
  await sql`ALTER TABLE dental_appointments ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id)`
  await sql`UPDATE dental_appointments SET updated_at = COALESCE(updated_at, created_at, now()) WHERE updated_at IS NULL`
  await sql`CREATE INDEX IF NOT EXISTS dental_appointments_review_status_idx ON dental_appointments (clinic_id, review_status, start_time)`
  await sql`CREATE INDEX IF NOT EXISTS dental_appointments_patient_activity_idx ON dental_appointments (clinic_id, patient_id, updated_at DESC)`
  await sql`CREATE INDEX IF NOT EXISTS dental_appointments_clinic_active_idx ON dental_appointments (clinic_id, is_active, start_time)`

  await sql`ALTER TABLE patient_payments ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'completed'`
  await sql`ALTER TABLE patient_payments ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true`
  await sql`ALTER TABLE patient_payments ADD COLUMN IF NOT EXISTS due_date TEXT`


  // Extend inventory_items
  await sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS brand TEXT`
  await sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS expiry_date TEXT`
  await sql`ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS supplier_name TEXT`

  // Extend device_maintenances
  await sql`ALTER TABLE device_maintenances ADD COLUMN IF NOT EXISTS serial_number TEXT`
  await sql`ALTER TABLE device_maintenances ADD COLUMN IF NOT EXISTS maintenance_firm TEXT`
  await sql`ALTER TABLE device_maintenances ADD COLUMN IF NOT EXISTS warranty_end TEXT`

  // Extend treatment_plans
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS tooth_number TEXT`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS indication TEXT`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS dcm_url TEXT`

  await sql`ALTER TABLE device_maintenances ADD COLUMN IF NOT EXISTS device_status TEXT NOT NULL DEFAULT 'active'`
  await sql`ALTER TABLE device_maintenances ADD COLUMN IF NOT EXISTS is_periodic BOOLEAN NOT NULL DEFAULT false`
  await sql`ALTER TABLE device_maintenances ADD COLUMN IF NOT EXISTS periodic_days INTEGER`
  await sql`ALTER TABLE device_maintenances ADD COLUMN IF NOT EXISTS next_maintenance_date TEXT`

  // Inventory movements log
  await sql`
    CREATE TABLE IF NOT EXISTS inventory_movements (
      id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      item_id    UUID NOT NULL REFERENCES inventory_items(id),
      type       TEXT NOT NULL,
      quantity   INTEGER NOT NULL,
      notes      TEXT,
      user_id    UUID REFERENCES users(id),
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `

  // Extend patient_payments with treatment_plan_id
  await sql`ALTER TABLE patient_payments ADD COLUMN IF NOT EXISTS treatment_plan_id UUID REFERENCES treatment_plans(id)`

  // ── Treatment Groups ──────────────────────────────────────────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS treatment_groups (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id  UUID NOT NULL REFERENCES patients(id),
      name        TEXT NOT NULL,
      description TEXT,
      status      TEXT NOT NULL DEFAULT 'active',
      created_by_id UUID REFERENCES users(id),
      updated_by_id UUID REFERENCES users(id),
      created_at  TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`ALTER TABLE treatment_groups ADD COLUMN IF NOT EXISTS created_by_id UUID REFERENCES users(id)`.catch(() => {})
  await sql`ALTER TABLE treatment_groups ADD COLUMN IF NOT EXISTS updated_by_id UUID REFERENCES users(id)`.catch(() => {})
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS group_id UUID REFERENCES treatment_groups(id)`
  await sql`ALTER TABLE treatment_plans ADD COLUMN IF NOT EXISTS doctor_id UUID REFERENCES users(id)`

  // ── Appointment Treatments (Junction) ──────────────────────────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS appointment_treatments (
      id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      appointment_id    UUID NOT NULL REFERENCES dental_appointments(id) ON DELETE CASCADE,
      treatment_plan_id UUID NOT NULL REFERENCES treatment_plans(id) ON DELETE CASCADE,
      session_number    INTEGER NOT NULL DEFAULT 1,
      session_status    TEXT NOT NULL DEFAULT 'planned',
      notes             TEXT,
      created_at        TIMESTAMPTZ DEFAULT now()
    )
  `

  // ── Patient Diseases ──────────────────────────────────────────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS patient_diseases (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id  UUID NOT NULL REFERENCES patients(id),
      name        TEXT NOT NULL,
      notes       TEXT,
      status      TEXT NOT NULL DEFAULT 'active',
      created_at  TIMESTAMPTZ DEFAULT now()
    )
  `

  // ── Consultations Updates ─────────────────────────────────────────────────
  await sql`ALTER TABLE consultations ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id)`.catch(() => {})
  await sql`ALTER TABLE consultations ADD COLUMN IF NOT EXISTS doctor_id UUID REFERENCES users(id)`.catch(() => {})
  await sql`ALTER TABLE consultations ADD COLUMN IF NOT EXISTS consultation_note TEXT`.catch(() => {})
  await sql`ALTER TABLE consultations ADD COLUMN IF NOT EXISTS disease_note TEXT`.catch(() => {})

  // ── Patient Notes ────────────────────────────────────────────────────────
  await sql`
    CREATE TABLE IF NOT EXISTS patient_notes (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      patient_id  UUID REFERENCES patients(id),
      phone       TEXT,
      content     TEXT NOT NULL,
      source      TEXT NOT NULL DEFAULT 'voice',
      status      TEXT NOT NULL DEFAULT 'unread',
      created_at  TIMESTAMPTZ DEFAULT now()
    )
  `

  // ── Unique Constraints ────────────────────────────────────────────────────
  await sql`ALTER TABLE users ADD CONSTRAINT users_email_unique UNIQUE (email)`.catch(() => {})
  await sql`ALTER TABLE user_sessions ADD CONSTRAINT user_sessions_token_jti_unique UNIQUE (token_jti)`.catch(() => {})

  // ── Drop Deprecated ───────────────────────────────────────────────────────
  await sql`DROP TABLE IF EXISTS doctors CASCADE`.catch(() => {})

  // ── WhatsApp preferences and Evolution API migration ──────────────────────
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_enabled BOOLEAN NOT NULL DEFAULT false`.catch(() => {})

  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS whatsapp_opt_out BOOLEAN NOT NULL DEFAULT false`.catch(() => {})
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS sms_opt_out BOOLEAN NOT NULL DEFAULT false`.catch(() => {})
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS email_opt_out BOOLEAN NOT NULL DEFAULT false`.catch(() => {})
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS is_archived BOOLEAN NOT NULL DEFAULT false`.catch(() => {})
  await sql`ALTER TABLE patients ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`.catch(() => {})
  await sql`CREATE INDEX IF NOT EXISTS patients_clinic_archive_idx ON patients (clinic_id, is_archived)`.catch(() => {})

  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_conversations (
      id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id         UUID NOT NULL REFERENCES clinics(id),
      patient_phone     TEXT NOT NULL,
      patient_id        UUID REFERENCES patients(id),
      history           JSONB NOT NULL DEFAULT '[]',
      last_message_at   TIMESTAMPTZ DEFAULT now(),
      window_expires_at TIMESTAMPTZ,
      created_at        TIMESTAMPTZ DEFAULT now(),
      updated_at        TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS idx_wa_conv_clinic_phone ON whatsapp_conversations(clinic_id, patient_phone)`.catch(() => {})

  await sql.begin(async tx => {
    await tx.unsafe(readFileSync(new URL('./evolution-migration.sql', import.meta.url), 'utf8'))
  })

  // ── n8n + Meta WhatsApp Cloud API bridge columns (idempotent) ─────────────
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_provider TEXT NOT NULL DEFAULT 'evolution'`
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS n8n_inbound_secret TEXT`
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS n8n_send_webhook_url TEXT`
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS meta_phone_number_id TEXT`
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS meta_waba_id TEXT`
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS meta_access_token TEXT`
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS meta_verify_token TEXT`
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS whatsapp_templates JSONB NOT NULL DEFAULT '[]'::jsonb`
  await sql`ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS last_inbound_at TIMESTAMPTZ`
  await sql`ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS sender_push_name TEXT`
  await sql`ALTER TABLE whatsapp_conversations ADD COLUMN IF NOT EXISTS active_dynamic_context JSONB`
  await sql`ALTER TABLE whatsapp_messages ADD COLUMN IF NOT EXISTS media JSONB`
  await sql`
    CREATE TABLE IF NOT EXISTS whatsapp_contacts (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id    UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      phone        TEXT NOT NULL,
      phone_last10 TEXT NOT NULL,
      remote_jid   TEXT,
      contact_name TEXT NOT NULL,
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS wa_contacts_clinic_phone10_idx ON whatsapp_contacts (clinic_id, phone_last10)`
  await sql`CREATE INDEX IF NOT EXISTS wa_contacts_clinic_jid_idx ON whatsapp_contacts (clinic_id, remote_jid)`

  // ── Per-clinic Gemini API key & AI token usage metering (Faz 6) ──────────
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS gemini_api_key TEXT`
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS gemini_key_last4 TEXT`
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS gemini_key_updated_at TIMESTAMPTZ`
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS gemini_key_updated_by UUID REFERENCES users(id)`
  await sql`ALTER TABLE clinics ADD COLUMN IF NOT EXISTS gemini_key_fingerprint TEXT`
  // 1 anahtar = 1 klinik: mevcut kayıtların parmak izi doldurulur (tek kayıt hata verirse atlanır)
  // ve kısmi benzersiz index yalnızca çakışma YOKSA oluşturulur.
  try {
    const { openSecret } = await import('../services/integration-secrets')
    const { createHash } = await import('node:crypto')
    const pending = await sql`SELECT id, gemini_api_key FROM clinics WHERE gemini_api_key IS NOT NULL AND gemini_key_fingerprint IS NULL`
    for (const row of pending) {
      try {
        const plain = openSecret(row.gemini_api_key as string).trim()
        if (!plain) continue
        await sql`UPDATE clinics SET gemini_key_fingerprint = ${createHash('sha256').update(plain).digest('hex')} WHERE id = ${row.id}`
      } catch { /* bu kayıt atlanır */ }
    }
    const dupes = await sql`
      SELECT 1 FROM clinics WHERE gemini_key_fingerprint IS NOT NULL
      GROUP BY gemini_key_fingerprint HAVING COUNT(*) > 1 LIMIT 1
    `
    if (dupes.length > 0) {
      console.warn('[migrate] Aynı API anahtarı birden fazla klinikte kayıtlı; benzersiz index oluşturulmadı.')
    } else {
      await sql`CREATE UNIQUE INDEX IF NOT EXISTS clinics_gemini_key_fingerprint_uniq ON clinics (gemini_key_fingerprint) WHERE gemini_key_fingerprint IS NOT NULL`
    }
  } catch (err) {
    console.warn('[migrate] Klinik anahtar parmak izi adımı atlandı:', err instanceof Error ? err.message : 'unknown')
  }
  await sql`
    CREATE TABLE IF NOT EXISTS platform_prompt_history (
      id         BIGSERIAL PRIMARY KEY,
      key        TEXT NOT NULL,
      value      TEXT NOT NULL,
      action     TEXT NOT NULL DEFAULT 'update',
      changed_by UUID,
      changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS platform_prompt_history_key_idx ON platform_prompt_history (key, changed_at DESC)`

  await sql`
    CREATE TABLE IF NOT EXISTS clinic_ai_usage_daily (
      clinic_id       UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      day             DATE NOT NULL DEFAULT (now() AT TIME ZONE 'Europe/Istanbul')::date,
      source          TEXT NOT NULL DEFAULT 'live_phone',
      prompt_tokens   BIGINT NOT NULL DEFAULT 0,
      response_tokens BIGINT NOT NULL DEFAULT 0,
      total_tokens    BIGINT NOT NULL DEFAULT 0,
      call_count      INTEGER NOT NULL DEFAULT 0,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (clinic_id, day, source)
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS clinic_ai_usage_daily_clinic_day_idx ON clinic_ai_usage_daily (clinic_id, day DESC)`

  await sql`
    CREATE TABLE IF NOT EXISTS platform_settings (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `

  // ── Multi-tenant clinics and hostname routing ────────────────────────────
  // Existing installations are backfilled into one default clinic. New
  // clinics are provisioned from a verified platform-admin login on a hostname
  // that was already routed to this application by Dokploy.
  const existingClinic = await sql`SELECT id FROM clinics ORDER BY created_at LIMIT 1`
  const defaultClinicId = existingClinic[0]?.id ?? (await sql`
    INSERT INTO clinics (name, is_active)
    VALUES (${process.env.DEFAULT_TENANT_NAME || process.env.DEFAULT_CLINIC_NAME || 'Varsayılan İşletme'}, true)
    RETURNING id
  `)[0]!.id

  // ── Finance, e-document and online collection foundation ───────────────
  // These are deliberately independent from patient_payments: a collection
  // does not itself constitute an invoice. Amounts stay in the application's
  // existing TRY integer convention for backwards compatibility.
  await sql`
    CREATE TABLE IF NOT EXISTS clinic_finance_settings (
      clinic_id UUID PRIMARY KEY REFERENCES clinics(id) ON DELETE CASCADE,
      legal_name TEXT,
      tax_number TEXT,
      tax_office TEXT,
      mersis_number TEXT,
      address TEXT,
      email TEXT,
      invoice_prefix TEXT NOT NULL DEFAULT 'FTR',
      e_document_provider TEXT NOT NULL DEFAULT 'none',
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`
    CREATE TABLE IF NOT EXISTS financial_documents (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id UUID REFERENCES patients(id),
      payment_id UUID REFERENCES patient_payments(id),
      document_type TEXT NOT NULL DEFAULT 'e_archive_draft',
      status TEXT NOT NULL DEFAULT 'draft',
      document_number TEXT NOT NULL,
      issue_date TEXT NOT NULL,
      due_date TEXT,
      recipient_name TEXT NOT NULL,
      recipient_identifier TEXT,
      recipient_address TEXT,
      currency TEXT NOT NULL DEFAULT 'TRY',
      subtotal INTEGER NOT NULL DEFAULT 0,
      tax_total INTEGER NOT NULL DEFAULT 0,
      grand_total INTEGER NOT NULL DEFAULT 0,
      provider TEXT,
      provider_document_id TEXT,
      notes TEXT,
      created_by UUID REFERENCES users(id),
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS financial_documents_clinic_number_idx ON financial_documents (clinic_id, document_number)`
  await sql`CREATE INDEX IF NOT EXISTS financial_documents_clinic_issue_date_idx ON financial_documents (clinic_id, issue_date)`
  await sql`
    CREATE TABLE IF NOT EXISTS financial_document_lines (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      document_id UUID NOT NULL REFERENCES financial_documents(id) ON DELETE CASCADE,
      line_no INTEGER NOT NULL,
      description TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      unit_price INTEGER NOT NULL,
      tax_rate INTEGER NOT NULL DEFAULT 0,
      net_amount INTEGER NOT NULL,
      tax_amount INTEGER NOT NULL DEFAULT 0,
      total_amount INTEGER NOT NULL
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS financial_document_lines_document_idx ON financial_document_lines (document_id, line_no)`
  await sql`
    CREATE TABLE IF NOT EXISTS online_payment_providers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT false,
      merchant_id TEXT,
      api_key_encrypted TEXT,
      secret_encrypted TEXT,
      webhook_secret_encrypted TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS online_payment_providers_clinic_provider_idx ON online_payment_providers (clinic_id, provider)`
  await sql`
    CREATE TABLE IF NOT EXISTS online_payment_transactions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      payment_id UUID REFERENCES patient_payments(id),
      provider TEXT NOT NULL,
      provider_transaction_id TEXT,
      idempotency_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'prepared',
      amount INTEGER NOT NULL,
      currency TEXT NOT NULL DEFAULT 'TRY',
      checkout_url TEXT,
      callback_payload JSONB,
      expires_at TIMESTAMPTZ,
      paid_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS online_payment_transactions_idempotency_idx ON online_payment_transactions (clinic_id, idempotency_key)`
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS online_payment_transactions_provider_transaction_idx ON online_payment_transactions (provider, provider_transaction_id)`

  await sql`
    CREATE TABLE IF NOT EXISTS clinic_domains (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id   UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      hostname    TEXT NOT NULL UNIQUE,
      is_primary  BOOLEAN NOT NULL DEFAULT true,
      is_active   BOOLEAN NOT NULL DEFAULT true,
      created_at  TIMESTAMPTZ DEFAULT now(),
      updated_at  TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS clinic_domains_clinic_idx ON clinic_domains(clinic_id)`

  await sql`
    CREATE TABLE IF NOT EXISTS clinic_phone_numbers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      phone_number TEXT NOT NULL UNIQUE,
      label TEXT,
      is_active BOOLEAN NOT NULL DEFAULT true,
      is_primary BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS clinic_phone_numbers_clinic_idx ON clinic_phone_numbers(clinic_id)`

  await sql`
    CREATE TABLE IF NOT EXISTS clinic_settings (
      clinic_id  UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      key        TEXT NOT NULL,
      value      TEXT NOT NULL,
      updated_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (clinic_id, key)
    )
  `

  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_platform_admin BOOLEAN NOT NULL DEFAULT false`
  await sql`
    CREATE TABLE IF NOT EXISTS clinic_memberships (
      clinic_id  UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role       TEXT NOT NULL DEFAULT 'calisan',
      active     BOOLEAN NOT NULL DEFAULT true,
      created_at TIMESTAMPTZ DEFAULT now(),
      updated_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY (clinic_id, user_id)
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS clinic_memberships_user_idx ON clinic_memberships(user_id)`
  await sql`
    INSERT INTO clinic_memberships (clinic_id, user_id, role, active)
    SELECT ${defaultClinicId}, id, role, active FROM users
    ON CONFLICT (clinic_id, user_id) DO NOTHING
  `

  const tenantTables = [
    'sessions', 'appointments', 'conversation_flows', 'knowledge_documents', 'recordings',
    'knowledge_categories', 'dental_appointments', 'treatment_groups',
    'patient_payments', 'completed_works', 'shifts', 'shift_swap_requests',
    'notifications', 'audit_log', 'expenses', 'inventory_items',
    'device_maintenances', 'inventory_movements', 'waiting_list', 'attendance',
    'tooth_records', 'procedure_templates', 'doctor_notes', 'patient_anamnesis',
    'patient_diseases', 'doctor_availability', 'calendar_blocks',
    'material_usages', 'installment_plans', 'revenue_targets', 'patient_notes',
    'vip_assistants'
  ]
  for (const table of tenantTables) {
    await sql.unsafe(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS clinic_id UUID REFERENCES clinics(id)`)
    await sql.unsafe(`UPDATE "${table}" SET clinic_id = $1 WHERE clinic_id IS NULL`, [defaultClinicId])
    await sql.unsafe(`CREATE INDEX IF NOT EXISTS "${table}_clinic_idx" ON "${table}" (clinic_id)`)
  }
  await sql`ALTER TABLE sessions ALTER COLUMN clinic_id SET NOT NULL`
  // These legacy tables can contain rows created by older deployments. Keep
  // the startup migration recoverable: the backfill above scopes existing
  // rows, while the application schema requires clinic_id for every new row.
  // Database NOT NULL enforcement can be added later as a verified, offline
  // constraint migration after production data has been audited.
  await sql`UPDATE patients SET clinic_id = ${defaultClinicId} WHERE clinic_id IS NULL`
  await sql`UPDATE treatment_plans SET clinic_id = ${defaultClinicId} WHERE clinic_id IS NULL`
  await sql`UPDATE consultations SET clinic_id = ${defaultClinicId} WHERE clinic_id IS NULL`
  await sql`UPDATE notification_templates SET clinic_id = ${defaultClinicId} WHERE clinic_id IS NULL`

  // Values that only need to be unique inside a clinic must not remain global.
  await sql`ALTER TABLE knowledge_categories DROP CONSTRAINT IF EXISTS knowledge_categories_slug_unique`
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS knowledge_categories_clinic_slug_unique ON knowledge_categories (clinic_id, slug)`

  await sql`
    CREATE TABLE IF NOT EXISTS knowledge_doc_chunks (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id      UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      document_id    UUID NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
      chunk_index    INTEGER NOT NULL DEFAULT 0,
      content        TEXT NOT NULL DEFAULT '',
      call_direction TEXT NOT NULL DEFAULT 'both',
      embedding      vector(768),
      created_at     TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS knowledge_doc_chunks_doc_idx ON knowledge_doc_chunks (document_id, chunk_index)`
  await sql`CREATE INDEX IF NOT EXISTS knowledge_doc_chunks_clinic_idx ON knowledge_doc_chunks (clinic_id)`
  await sql`CREATE INDEX IF NOT EXISTS knowledge_doc_chunks_embedding_idx ON knowledge_doc_chunks USING hnsw (embedding vector_cosine_ops)`

  await sql`ALTER TABLE vip_assistants DROP CONSTRAINT IF EXISTS vip_assistants_phone_unique`
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS vip_assistants_clinic_phone_unique ON vip_assistants (clinic_id, phone)`

  // Add business_template column idempotently; backfill legacy dental clinics ONLY on first creation
  await sql.unsafe(`
    DO $$
    DECLARE
      has_catalog boolean := to_regclass('public.treatment_catalog') IS NOT NULL;
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'clinics' AND column_name = 'business_template'
      ) THEN
        ALTER TABLE clinics ADD COLUMN business_template TEXT NOT NULL DEFAULT 'general';
        UPDATE clinics c
        SET business_template = 'dental_clinic'
        WHERE EXISTS (SELECT 1 FROM patients p WHERE p.clinic_id = c.id)
           OR EXISTS (SELECT 1 FROM treatment_plans tp WHERE tp.clinic_id = c.id)
           OR EXISTS (SELECT 1 FROM treatment_groups tg WHERE tg.clinic_id = c.id);
        IF has_catalog THEN
          EXECUTE '
            UPDATE clinics c
            SET business_template = ''dental_clinic''
            WHERE c.business_template = ''general''
              AND EXISTS (SELECT 1 FROM treatment_catalog tc WHERE tc.clinic_id = c.id)
          ';
        END IF;
      END IF;
    END $$;
  `)
  await sql`CREATE INDEX IF NOT EXISTS clinics_business_template_idx ON clinics (business_template)`

  await sql`
    CREATE TABLE IF NOT EXISTS doctor_leaves (
      id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id            UUID REFERENCES clinics(id) ON DELETE CASCADE,
      doctor_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      substitute_doctor_id UUID REFERENCES users(id) ON DELETE SET NULL,
      date                 TEXT NOT NULL,
      start_time           TEXT NOT NULL,
      end_time             TEXT NOT NULL,
      is_full_day          BOOLEAN NOT NULL DEFAULT false,
      reason               TEXT,
      notes                TEXT,
      created_by           UUID REFERENCES users(id),
      created_at           TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`ALTER TABLE doctor_leaves ADD COLUMN IF NOT EXISTS substitute_doctor_id UUID REFERENCES users(id) ON DELETE SET NULL`
  await sql`CREATE INDEX IF NOT EXISTS doctor_leaves_clinic_date_idx ON doctor_leaves (clinic_id, date)`
  await sql`CREATE INDEX IF NOT EXISTS doctor_leaves_doctor_date_idx ON doctor_leaves (doctor_id, date)`

  await sql`
    CREATE TABLE IF NOT EXISTS patient_activity_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id UUID REFERENCES clinics(id) ON DELETE CASCADE,
      patient_id UUID REFERENCES patients(id) ON DELETE CASCADE,
      appointment_id UUID,
      treatment_id UUID,
      category TEXT NOT NULL DEFAULT 'appointment',
      event_type TEXT NOT NULL,
      title TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      actor_type TEXT NOT NULL DEFAULT 'desk',
      actor_name TEXT,
      note TEXT,
      created_at TIMESTAMPTZ DEFAULT now()
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS patient_activity_logs_patient_idx ON patient_activity_logs (clinic_id, patient_id, created_at DESC)`

  await sql`
    CREATE TABLE IF NOT EXISTS staff_invitations (
      id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id          UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      email              TEXT NOT NULL,
      name               TEXT NOT NULL,
      role               TEXT NOT NULL DEFAULT 'calisan',
      specialty          TEXT,
      color              TEXT,
      token_hash         TEXT NOT NULL UNIQUE,
      status             TEXT NOT NULL DEFAULT 'pending',
      kvkk_text_version  TEXT NOT NULL,
      kvkk_text_snapshot TEXT NOT NULL,
      kvkk_accepted_at   TIMESTAMPTZ,
      invited_by         UUID REFERENCES users(id),
      accepted_user_id   UUID REFERENCES users(id),
      expires_at         TIMESTAMPTZ NOT NULL,
      created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
      accepted_at        TIMESTAMPTZ
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS staff_invitations_clinic_status_idx ON staff_invitations (clinic_id, status)`
  await sql`CREATE INDEX IF NOT EXISTS staff_invitations_email_idx ON staff_invitations (clinic_id, email)`

  await sql`
    CREATE TABLE IF NOT EXISTS flow_ai_messages (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      clinic_id      UUID NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
      direction      TEXT NOT NULL DEFAULT 'inbound',
      role           TEXT NOT NULL,
      content        TEXT NOT NULL,
      applied_flow   BOOLEAN NOT NULL DEFAULT false,
      node_count     INTEGER,
      edge_count     INTEGER,
      change_summary TEXT,
      previous_flow  JSONB,
      created_by     UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `
  await sql`CREATE INDEX IF NOT EXISTS flow_ai_messages_clinic_dir_created_idx ON flow_ai_messages (clinic_id, direction, created_at ASC)`

  // Copy legacy global settings into the default clinic without removing the
  // old table yet; this keeps rollback and mixed-version deployments safe.
  await sql`
    INSERT INTO clinic_settings (clinic_id, key, value, updated_at)
    SELECT ${defaultClinicId}, key, value, updated_at FROM business_settings
    ON CONFLICT (clinic_id, key) DO NOTHING
  `

  const configuredHosts = new Set<string>(['aksatmaz.com', 'localhost', '127.0.0.1'])
  const rawHosts = [process.env.DEFAULT_TENANT_HOSTS, process.env.DEFAULT_CLINIC_HOSTS]
    .filter(Boolean)
    .join(',')
  for (const raw of rawHosts.split(',')) {
    const host = raw.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0]?.split(':')[0]
    if (host) configuredHosts.add(host)
  }
  try {
    if (process.env.CLIENT_APP_URL) configuredHosts.add(new URL(process.env.CLIENT_APP_URL).hostname.toLowerCase())
  } catch {}
  for (const hostname of configuredHosts) {
    await sql`
      INSERT INTO clinic_domains (clinic_id, hostname, is_primary, is_active)
      VALUES (${defaultClinicId}, ${hostname}, true, true)
      ON CONFLICT (hostname) DO NOTHING
    `
  }

  // Snapshot once: later renames and explicitly removed aliases must stay untouched.
  await sql.begin(async tx => {
    const started = await tx`INSERT INTO platform_settings (key, value) VALUES ('tenancy.addresses.v1', '1')
      ON CONFLICT (key) DO NOTHING RETURNING key`
    if (!started.length) return
    const businesses = await tx<{ id: string; name: string }[]>`SELECT id, name FROM clinics WHERE id <> ${defaultClinicId}`
    const candidates = new Map<string, string[]>()
    for (const { id, name } of businesses) {
      const label = businessLabel(name)
      const group = candidates.get(label) ?? []
      group.push(id)
      candidates.set(label, group)
    }
    for (const [label, ids] of candidates) {
      const hostname = label + BUSINESS_SUFFIX
      if (ids.length === 1 && !businessAddressError(label)) {
        const inserted = await tx`INSERT INTO clinic_domains (clinic_id, hostname, is_primary, is_active)
          VALUES (${ids[0]!}, ${hostname}, false, true) ON CONFLICT (hostname) DO NOTHING RETURNING id`
        if (inserted.length) continue
      }
      for (const id of ids) {
        await tx`INSERT INTO clinic_settings (clinic_id, key, value)
          SELECT ${id}, 'tenancy.address_review', '1' WHERE NOT EXISTS (
            SELECT 1 FROM clinic_domains WHERE clinic_id = ${id} AND hostname = ${hostname} AND is_active
          ) ON CONFLICT DO NOTHING`
      }
    }
  })

  for (const ddl of integrationDDL) await sql.unsafe(ddl)
  for (const ddl of treatmentPlanningDDL) await sql.unsafe(ddl)
  for (const ddl of dynamicTablesDDL) await sql.unsafe(ddl)
  for (const ddl of subscriptionDDL) await sql.unsafe(ddl)

  console.log('[Migration] Tamamlandı — şema hazır')
  await sql.end()
}

runMigrations().catch((err) => {
  console.error('[Migration] Hata:', err)
  process.exit(1)
})
