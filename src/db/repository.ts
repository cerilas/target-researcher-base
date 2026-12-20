import crypto from "node:crypto";
import { getDb } from "./index.js";
import type {
  AkbisDetailedData,
  AkbisStats,
  ConsultingArea,
  CvMeta,
  ExternalProfileLink,
  ResearcherDetail,
  ResearcherSummary,
  ScrapedAkbisProfile,
  SyncLogItem,
  SyncStatus,
  WorkflowStatus,
} from "../shared/types.js";

const EMPTY_STATS: AkbisStats = {
  articleCount: 0,
  proceedingCount: 0,
  bookCount: 0,
  projectCount: 0,
  patentCount: 0,
  thesisCount: 0,
  courseCount: 0,
  awardCount: 0,
  membershipCount: 0,
  adminDutyCount: 0,
  educationCount: 0,
  academicHistoryCount: 0,
};

const EMPTY_AKBIS_DATA: AkbisDetailedData = {
  education: [],
  academicHistory: [],
  books: [],
  articles: [],
  proceedings: [],
  projects: [],
  courses: [],
  theses: [],
  awards: [],
  patents: [],
  memberships: [],
  adminDuties: [],
  extraSections: [],
};

function parseJsonField<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === "string") {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return val as T;
}

function toIso(val: unknown): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function mapSummaryRow(row: any): ResearcherSummary {
  const latestCv: CvMeta | null = row.cv_id
    ? {
        id: Number(row.cv_id),
        filename: String(row.cv_filename),
        mimeType: String(row.cv_mime_type),
        fileSize: Number(row.cv_file_size),
        uploadedAt: toIso(row.cv_uploaded_at) ?? new Date().toISOString(),
      }
    : null;

  return {
    id: Number(row.id),
    akbisUrl: String(row.akbis_url),
    akbisId: row.akbis_id ?? null,
    title: row.title ?? null,
    fullName: String(row.full_name),
    photoUrl: row.photo_url ?? null,
    university: row.university ?? null,
    faculty: row.faculty ?? null,
    department: row.department ?? null,
    basicField: row.basic_field ?? null,
    scienceField: row.science_field ?? null,
    keywords: parseJsonField<string[]>(row.keywords, []),
    email: row.email ?? null,
    phone: row.phone ?? null,
    stats: {
      ...EMPTY_STATS,
      ...parseJsonField<Partial<AkbisStats>>(row.stats, {}),
    },
    syncStatus: (row.sync_status as SyncStatus) || "pending",
    syncError: row.sync_error ?? null,
    lastSyncedAt: toIso(row.last_synced_at),
    inviteToken: row.invite_token ?? null,
    inviteCreatedAt: toIso(row.invite_created_at),
    inviteOpenedAt: toIso(row.invite_opened_at),
    workflowStatus: (row.workflow_status as WorkflowStatus) || "scraped",
    approvedConsultingAreas: parseJsonField<ConsultingArea[]>(
      row.approved_consulting_areas,
      []
    ),
    aiSuggestedAreas: parseJsonField<ConsultingArea[]>(
      row.ai_suggested_areas,
      []
    ),
    professorNotes: row.professor_notes ?? null,
    approvedAt: toIso(row.approved_at),
    latestCv,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    updatedAt: toIso(row.updated_at) ?? new Date().toISOString(),
  };
}

function mapDetailRow(row: any): ResearcherDetail {
  const summary = mapSummaryRow(row);
  return {
    ...summary,
    externalLinks: parseJsonField<ExternalProfileLink[]>(
      row.external_links,
      []
    ),
    akbisData: {
      ...EMPTY_AKBIS_DATA,
      ...parseJsonField<Partial<AkbisDetailedData>>(row.akbis_data, {}),
    },
  };
}

const SUMMARY_SELECT = `
  SELECT
    r.id,
    r.akbis_url,
    r.akbis_id,
    r.title,
    r.full_name,
    r.photo_url,
    r.university,
    r.faculty,
    r.department,
    r.basic_field,
    r.science_field,
    r.keywords,
    r.email,
    r.phone,
    r.stats,
    r.sync_status,
    r.sync_error,
    r.last_synced_at,
    r.invite_token,
    r.invite_created_at,
    r.invite_opened_at,
    r.workflow_status,
    r.ai_suggested_areas,
    r.approved_consulting_areas,
    r.professor_notes,
    r.approved_at,
    r.created_at,
    r.updated_at,
    cv.id AS cv_id,
    cv.filename AS cv_filename,
    cv.mime_type AS cv_mime_type,
    cv.file_size AS cv_file_size,
    cv.uploaded_at AS cv_uploaded_at
  FROM researchers r
  LEFT JOIN LATERAL (
    SELECT id, filename, mime_type, file_size, uploaded_at
    FROM researcher_cvs
    WHERE researcher_id = r.id
    ORDER BY uploaded_at DESC
    LIMIT 1
  ) cv ON TRUE
`;

export async function listResearchers(): Promise<ResearcherSummary[]> {
  const db = getDb();
  const res = await db.query(
    `${SUMMARY_SELECT} ORDER BY r.updated_at DESC, r.id DESC`
  );
  return res.rows.map(mapSummaryRow);
}

export async function getResearcherById(
  id: number
): Promise<ResearcherDetail | null> {
  const db = getDb();
  const res = await db.query(
    `
    SELECT
      r.*,
      cv.id AS cv_id,
      cv.filename AS cv_filename,
      cv.mime_type AS cv_mime_type,
      cv.file_size AS cv_file_size,
      cv.uploaded_at AS cv_uploaded_at
    FROM researchers r
    LEFT JOIN LATERAL (
      SELECT id, filename, mime_type, file_size, uploaded_at
      FROM researcher_cvs
      WHERE researcher_id = r.id
      ORDER BY uploaded_at DESC
      LIMIT 1
    ) cv ON TRUE
    WHERE r.id = $1
    `,
    [id]
  );
  if (res.rows.length === 0) return null;
  return mapDetailRow(res.rows[0]);
}

export async function getResearcherByInviteToken(
  token: string
): Promise<ResearcherDetail | null> {
  const db = getDb();
  const res = await db.query(
    `
    SELECT
      r.*,
      cv.id AS cv_id,
      cv.filename AS cv_filename,
      cv.mime_type AS cv_mime_type,
      cv.file_size AS cv_file_size,
      cv.uploaded_at AS cv_uploaded_at
    FROM researchers r
    LEFT JOIN LATERAL (
      SELECT id, filename, mime_type, file_size, uploaded_at
      FROM researcher_cvs
      WHERE researcher_id = r.id
      ORDER BY uploaded_at DESC
      LIMIT 1
    ) cv ON TRUE
    WHERE r.invite_token = $1
    `,
    [token]
  );
  if (res.rows.length === 0) return null;
  return mapDetailRow(res.rows[0]);
}

export async function markInviteOpened(id: number): Promise<void> {
  const db = getDb();
  await db.query(
    `
    UPDATE researchers
    SET invite_opened_at = COALESCE(invite_opened_at, NOW())
    WHERE id = $1
    `,
    [id]
  );
}

export async function upsertPlaceholderResearcher(
  akbisUrl: string,
  akbisId: string | null
): Promise<{ id: number; isNew: boolean }> {
  const db = getDb();
  const existing = await db.query<{ id: number }>(
    `SELECT id FROM researchers WHERE akbis_url = $1`,
    [akbisUrl]
  );
  if (existing.rows.length > 0) {
    await db.query(
      `UPDATE researchers SET sync_status = 'syncing', updated_at = NOW() WHERE id = $1`,
      [existing.rows[0].id]
    );
    return { id: Number(existing.rows[0].id), isNew: false };
  }

  const inserted = await db.query<{ id: number }>(
    `
    INSERT INTO researchers (akbis_url, akbis_id, full_name, sync_status)
    VALUES ($1, $2, $3, 'syncing')
    RETURNING id
    `,
    [akbisUrl, akbisId, "AKBİS'ten Çekiliyor..."]
  );
  return { id: Number(inserted.rows[0].id), isNew: true };
}

export async function saveScrapedProfile(
  researcherId: number,
  profile: ScrapedAkbisProfile
): Promise<void> {
  const db = getDb();
  await db.query(
    `
    UPDATE researchers
    SET
      akbis_url = $2,
      akbis_id = $3,
      title = $4,
      full_name = $5,
      photo_url = $6,
      university = $7,
      faculty = $8,
      department = $9,
      basic_field = $10,
      science_field = $11,
      keywords = $12::jsonb,
      email = $13,
      phone = $14,
      external_links = $15::jsonb,
      stats = $16::jsonb,
      akbis_data = $17::jsonb,
      sync_status = 'synced',
      sync_error = NULL,
      last_synced_at = NOW(),
      updated_at = NOW()
    WHERE id = $1
    `,
    [
      researcherId,
      profile.akbisUrl,
      profile.akbisId,
      profile.title,
      profile.fullName,
      profile.photoUrl,
      profile.university,
      profile.faculty,
      profile.department,
      profile.basicField,
      profile.scienceField,
      JSON.stringify(profile.keywords),
      profile.email,
      profile.phone,
      JSON.stringify(profile.externalLinks),
      JSON.stringify(profile.stats),
      JSON.stringify(profile.data),
    ]
  );
}

export async function markSyncError(
  researcherId: number,
  errorMessage: string
): Promise<void> {
  const db = getDb();
  await db.query(
    `
    UPDATE researchers
    SET
      sync_status = 'error',
      sync_error = $2,
      updated_at = NOW()
    WHERE id = $1
    `,
    [researcherId, errorMessage]
  );
}

export async function markSyncPending(
  researcherId: number,
  note = "Yerel Türkiye ajanı bekleniyor"
): Promise<void> {
  const db = getDb();
  await db.query(
    `
    UPDATE researchers
    SET
      sync_status = 'pending',
      sync_error = $2,
      updated_at = NOW()
    WHERE id = $1
    `,
    [researcherId, note]
  );
}

export async function listPendingSyncResearchers(): Promise<
  Array<{ id: number; akbisUrl: string; fullName: string }>
> {
  const db = getDb();
  const res = await db.query(
    `
    SELECT id, akbis_url, full_name
    FROM researchers
    WHERE sync_status = 'pending'
    ORDER BY updated_at ASC, id ASC
    `
  );
  return res.rows.map((r) => ({
    id: Number(r.id),
    akbisUrl: String(r.akbis_url),
    fullName: String(r.full_name),
  }));
}

export async function addSyncLog(params: {
  researcherId: number | null;
  triggerType: "initial" | "manual" | "scheduled";
  status: "success" | "error";
  message: string;
  itemsSummary?: Partial<AkbisStats> | null;
}): Promise<void> {
  const db = getDb();
  await db.query(
    `
    INSERT INTO sync_logs (researcher_id, trigger_type, status, message, items_summary)
    VALUES ($1, $2, $3, $4, $5::jsonb)
    `,
    [
      params.researcherId,
      params.triggerType,
      params.status,
      params.message,
      params.itemsSummary ? JSON.stringify(params.itemsSummary) : null,
    ]
  );
}

export async function listRecentSyncLogs(limit = 30): Promise<SyncLogItem[]> {
  const db = getDb();
  const res = await db.query(
    `
    SELECT
      l.id,
      l.researcher_id,
      r.full_name AS researcher_name,
      l.trigger_type,
      l.status,
      l.message,
      l.items_summary,
      l.created_at
    FROM sync_logs l
    LEFT JOIN researchers r ON r.id = l.researcher_id
    ORDER BY l.created_at DESC
    LIMIT $1
    `,
    [limit]
  );
  return res.rows.map((row) => ({
    id: Number(row.id),
    researcherId: row.researcher_id ? Number(row.researcher_id) : null,
    researcherName: row.researcher_name ?? null,
    triggerType: String(row.trigger_type),
    status: String(row.status),
    message: row.message ?? null,
    itemsSummary: parseJsonField(row.items_summary, null),
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  }));
}

export async function deleteResearcher(id: number): Promise<boolean> {
  const db = getDb();
  const res = await db.query(`DELETE FROM researchers WHERE id = $1`, [id]);
  return (res.rowCount ?? 0) > 0;
}

export async function bulkDeleteResearchers(ids: number[]): Promise<number> {
  if (ids.length === 0) return 0;
  const db = getDb();
  const placeholders = ids.map((_, idx) => `$${idx + 1}`).join(", ");
  const res = await db.query(
    `DELETE FROM researchers WHERE id IN (${placeholders})`,
    ids
  );
  return res.rowCount ?? 0;
}

export async function deleteAllResearchers(): Promise<number> {
  const db = getDb();
  const res = await db.query(`DELETE FROM researchers`);
  return res.rowCount ?? 0;
}

export async function createOrGetInviteToken(
  researcherId: number,
  regenerate = false
): Promise<string | null> {
  const db = getDb();
  const current = await db.query<{
    invite_token: string | null;
    workflow_status: string;
  }>(
    `SELECT invite_token, workflow_status FROM researchers WHERE id = $1`,
    [researcherId]
  );
  if (current.rows.length === 0) return null;

  const existingToken = current.rows[0].invite_token;
  if (existingToken && !regenerate) {
    return existingToken;
  }

  const token = crypto.randomBytes(24).toString("base64url");
  const nextStatus =
    current.rows[0].workflow_status === "scraped"
      ? "invited"
      : current.rows[0].workflow_status;

  await db.query(
    `
    UPDATE researchers
    SET
      invite_token = $2,
      invite_created_at = NOW(),
      workflow_status = $3,
      updated_at = NOW()
    WHERE id = $1
    `,
    [researcherId, token, nextStatus]
  );
  return token;
}

export async function saveResearcherCv(params: {
  researcherId: number;
  filename: string;
  mimeType: string;
  fileSize: number;
  fileData: Buffer;
  extractedText: string | null;
}): Promise<CvMeta> {
  const db = getDb();
  const inserted = await db.query<{
    id: number;
    uploaded_at: Date | string;
  }>(
    `
    INSERT INTO researcher_cvs (
      researcher_id, filename, mime_type, file_size, file_data, extracted_text
    )
    VALUES ($1, $2, $3, $4, $5, $6)
    RETURNING id, uploaded_at
    `,
    [
      params.researcherId,
      params.filename,
      params.mimeType,
      params.fileSize,
      params.fileData,
      params.extractedText,
    ]
  );

  await db.query(
    `
    UPDATE researchers
    SET
      workflow_status = CASE
        WHEN workflow_status IN ('scraped', 'invited') THEN 'cv_uploaded'
        ELSE workflow_status
      END,
      updated_at = NOW()
    WHERE id = $1
    `,
    [params.researcherId]
  );

  return {
    id: Number(inserted.rows[0].id),
    filename: params.filename,
    mimeType: params.mimeType,
    fileSize: params.fileSize,
    uploadedAt:
      toIso(inserted.rows[0].uploaded_at) ?? new Date().toISOString(),
  };
}

export async function getLatestResearcherCvWithData(
  researcherId: number
): Promise<{
  id: number;
  filename: string;
  mimeType: string;
  fileSize: number;
  fileData: Buffer;
  extractedText: string | null;
  uploadedAt: string;
} | null> {
  const db = getDb();
  const res = await db.query(
    `
    SELECT id, filename, mime_type, file_size, file_data, extracted_text, uploaded_at
    FROM researcher_cvs
    WHERE researcher_id = $1
    ORDER BY uploaded_at DESC
    LIMIT 1
    `,
    [researcherId]
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  const rawBytes = row.file_data;
  const buf = Buffer.isBuffer(rawBytes)
    ? rawBytes
    : Buffer.from(rawBytes as Uint8Array);

  return {
    id: Number(row.id),
    filename: String(row.filename),
    mimeType: String(row.mime_type),
    fileSize: Number(row.file_size),
    fileData: buf,
    extractedText: row.extracted_text ?? null,
    uploadedAt: toIso(row.uploaded_at) ?? new Date().toISOString(),
  };
}

export async function saveAiSuggestedAreas(
  researcherId: number,
  areas: ConsultingArea[]
): Promise<void> {
  const db = getDb();
  await db.query(
    `
    UPDATE researchers
    SET
      ai_suggested_areas = $2::jsonb,
      workflow_status = CASE
        WHEN workflow_status = 'approved' THEN 'approved'
        ELSE 'ai_generated'
      END,
      updated_at = NOW()
    WHERE id = $1
    `,
    [researcherId, JSON.stringify(areas)]
  );
}

export async function saveApprovedConsultingAreas(params: {
  researcherId: number;
  areas: ConsultingArea[];
  professorNotes?: string | null;
}): Promise<void> {
  const db = getDb();
  await db.query(
    `
    UPDATE researchers
    SET
      approved_consulting_areas = $2::jsonb,
      professor_notes = $3,
      workflow_status = 'approved',
      approved_at = NOW(),
      updated_at = NOW()
    WHERE id = $1
    `,
    [
      params.researcherId,
      JSON.stringify(params.areas),
      params.professorNotes ?? null,
    ]
  );
}

export async function adminUpdateConsultingAreas(params: {
  researcherId: number;
  areas: ConsultingArea[];
  professorNotes?: string | null;
}): Promise<boolean> {
  const db = getDb();
  if (params.areas.length > 0) {
    const res = await db.query(
      `
      UPDATE researchers
      SET
        approved_consulting_areas = $2::jsonb,
        professor_notes = $3,
        workflow_status = 'approved',
        approved_at = COALESCE(approved_at, NOW()),
        updated_at = NOW()
      WHERE id = $1
      `,
      [
        params.researcherId,
        JSON.stringify(params.areas),
        params.professorNotes ?? null,
      ]
    );
    return (res.rowCount ?? 0) > 0;
  }

  const res = await db.query(
    `
    UPDATE researchers
    SET
      approved_consulting_areas = '[]'::jsonb,
      professor_notes = $2,
      approved_at = NULL,
      workflow_status = CASE
        WHEN jsonb_array_length(ai_suggested_areas) > 0 THEN 'ai_generated'
        WHEN EXISTS (SELECT 1 FROM researcher_cvs c WHERE c.researcher_id = researchers.id) THEN 'cv_uploaded'
        WHEN invite_token IS NOT NULL THEN 'invited'
        ELSE 'scraped'
      END,
      updated_at = NOW()
    WHERE id = $1
    `,
    [params.researcherId, params.professorNotes ?? null]
  );
  return (res.rowCount ?? 0) > 0;
}

export async function getSetting(key: string): Promise<string | null> {
  const db = getDb();
  const res = await db.query<{ value: string }>(
    `SELECT value FROM app_settings WHERE key = $1`,
    [key]
  );
  if (res.rows.length === 0) return null;
  return res.rows[0].value;
}

export async function setSetting(key: string, value: string): Promise<void> {
  const db = getDb();
  await db.query(
    `
    INSERT INTO app_settings (key, value, updated_at)
    VALUES ($1, $2, NOW())
    ON CONFLICT (key) DO UPDATE SET
      value = EXCLUDED.value,
      updated_at = NOW()
    `,
    [key, value]
  );
}

export async function deleteSetting(key: string): Promise<void> {
  const db = getDb();
  await db.query(`DELETE FROM app_settings WHERE key = $1`, [key]);
}
