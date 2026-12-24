/**
 * Görselden okunan kodları ve anahtar kelimeleri işletmenin TÜM dinamik veri tablolarında
 * (stok, müşteri, ilan, poliçe, araç vb.) arar ve eşleşen kayıtları akışa aktarır.
 * Tek bir senaryoya veya tablo adına bağlı değildir.
 */
import type { ImageInsights } from './image-understanding'

export const MAX_IMAGE_TABLE_QUERIES = 6
export const MAX_IMAGE_TABLE_MATCHES = 5

export interface DynamicTableQueryResult {
  found: boolean
  tableName?: string
  record?: Record<string, unknown>
  records?: Array<Record<string, unknown>>
  fieldPatch: Record<string, unknown>
  message: string
}

export type DynamicTableQueryFn = (params: {
  clinicId: string
  tableIdOrName?: string
  searchValue?: string
  columnNameOrSlug?: string
  columnIds?: string[]
  phone?: string
}) => Promise<DynamicTableQueryResult>

export interface ImageTableMatch {
  tablo: string
  kayit: Record<string, unknown>
  eslesenDeger: string
  tamEslesme: boolean
}

export interface SearchCandidate {
  value: string
  kind: 'code' | 'keyword'
}

export function normalizeCodeToken(raw: unknown): string {
  if (raw === null || raw === undefined) return ''
  return String(raw)
    .trim()
    .toLocaleLowerCase('tr-TR')
    .replace(/[\s\-_/.:]+/g, '')
}

export function buildImageSearchCandidates(insights: ImageInsights): SearchCandidate[] {
  const candidates: SearchCandidate[] = []
  const seen = new Set<string>()

  const push = (value: string, kind: 'code' | 'keyword') => {
    const trimmed = value.trim()
    if (!trimmed) return
    const dedupeKey = trimmed.toLocaleLowerCase('tr-TR')
    if (seen.has(dedupeKey)) return
    seen.add(dedupeKey)
    candidates.push({ value: trimmed, kind })
  }

  for (const code of insights.kodlar) {
    push(code, 'code')
    const compact = code.replace(/[\s\-_/.]+/g, '')
    if (compact.length >= 3 && compact.toLocaleLowerCase('tr-TR') !== code.trim().toLocaleLowerCase('tr-TR')) {
      push(compact, 'code')
    }
  }

  let kwCount = 0
  for (const kw of insights.anahtarKelimeler) {
    const trimmed = kw.trim()
    if (trimmed.length < 3) continue
    const before = candidates.length
    push(trimmed, 'keyword')
    if (candidates.length > before) {
      kwCount++
      if (kwCount >= 3) break
    }
  }

  return candidates.slice(0, MAX_IMAGE_TABLE_QUERIES)
}

export function recordHasExactCodeMatch(record: Record<string, unknown>, candidate: string): boolean {
  const target = normalizeCodeToken(candidate)
  if (target.length < 2) return false
  for (const val of Object.values(record)) {
    if (val === null || val === undefined) continue
    if (typeof val === 'object') continue
    if (normalizeCodeToken(val) === target) return true
  }
  return false
}

function recordFingerprint(tableName: string, record: Record<string, unknown>): string {
  const entries = Object.keys(record)
    .sort()
    .map(k => [k, record[k]])
  return `${tableName}::${JSON.stringify(entries)}`
}

async function defaultQueryDynamicTableRecord(params: {
  clinicId: string
  tableIdOrName?: string
  searchValue?: string
  columnNameOrSlug?: string
  columnIds?: string[]
  phone?: string
}): Promise<DynamicTableQueryResult> {
  const { queryDynamicTableRecord } = await import('../db/repositories/dynamic-tables')
  return queryDynamicTableRecord(params)
}

export async function matchImageInsightsToTables(params: {
  clinicId: string
  insights: ImageInsights
  tableIdOrName?: string
  columnIds?: string[]
  query?: DynamicTableQueryFn
}): Promise<{ matches: ImageTableMatch[]; fieldPatch: Record<string, unknown>; queriesRun: number }> {
  const queryFn = params.query ?? defaultQueryDynamicTableRecord
  const candidates = buildImageSearchCandidates(params.insights)
  if (candidates.length === 0) {
    return { matches: [], fieldPatch: {}, queriesRun: 0 }
  }

  const targetTable = params.tableIdOrName?.trim() || undefined
  const targetColumnIds = Array.isArray(params.columnIds)
    ? params.columnIds.map(id => String(id || '').trim()).filter(Boolean)
    : []

  const matches: ImageTableMatch[] = []
  const seenRecords = new Set<string>()
  const fieldPatch: Record<string, unknown> = {}
  let queriesRun = 0
  let foundExactCode = false

  for (const candidate of candidates) {
    if (queriesRun >= MAX_IMAGE_TABLE_QUERIES || matches.length >= MAX_IMAGE_TABLE_MATCHES) break
    queriesRun++
    let res: DynamicTableQueryResult
    try {
      res = await queryFn({
        clinicId: params.clinicId,
        searchValue: candidate.value,
        ...(targetTable ? { tableIdOrName: targetTable } : {}),
        ...(targetColumnIds.length > 0 ? { columnIds: targetColumnIds } : {}),
      })
    } catch {
      continue
    }
    if (!res.found) continue

    const tableName = res.tableName || 'Veri Tablosu'
    const rows = Array.isArray(res.records) && res.records.length > 0
      ? res.records
      : res.record
        ? [res.record]
        : []

    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const fp = recordFingerprint(tableName, row)
      if (seenRecords.has(fp)) continue
      seenRecords.add(fp)
      const exact = candidate.kind === 'code' && recordHasExactCodeMatch(row, candidate.value)
      if (exact) foundExactCode = true
      matches.push({
        tablo: tableName,
        kayit: row,
        eslesenDeger: candidate.value,
        tamEslesme: exact,
      })
      if (matches.length >= MAX_IMAGE_TABLE_MATCHES) break
    }

    if (res.fieldPatch && typeof res.fieldPatch === 'object') {
      for (const [k, v] of Object.entries(res.fieldPatch)) {
        if (!(k in fieldPatch)) fieldPatch[k] = v
      }
    }

    if (foundExactCode) break
  }

  matches.sort((a, b) => Number(b.tamEslesme) - Number(a.tamEslesme))
  return { matches, fieldPatch, queriesRun }
}
