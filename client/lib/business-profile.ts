// İşletme ve Kayıtlar sekmesinin saf (tarayıcı güvenli) veri katmanı.
// Genel işletme bilgileri sunucuda, ürün/hizmet kayıtları tarayıcıda saklanır.

export const WEEK_DAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'] as const
export const WEEK_DAYS_SHORT = ['Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt', 'Paz'] as const

export type TimeRange = { start: string; end: string }
export type DayHours = { open: boolean; ranges: TimeRange[] }
/** 7 elemanlı dizi; 0 = Pazartesi … 6 = Pazar */
export type WeeklyHours = DayHours[]

export type BusinessLocation = { lat: number; lng: number; address: string }

/** Ek işletme / şube kaydı. */
export type ExtraBusiness = {
  id: string
  name: string
  location: BusinessLocation | null
  addressDirections: string
  hours: WeeklyHours
}

export type BusinessProfile = {
  name: string
  primaryCategory: string
  extraCategories: string[]
  location: BusinessLocation | null
  addressDirections: string
  hours: WeeklyHours
  /** Ek işletmeler / şubeler. */
  extraBusinesses?: ExtraBusiness[]
  updatedAt?: string
}

export type OfferingKind = 'urun' | 'hizmet'
export type OfferingItem = { id: string; kind: OfferingKind; title: string; content: string; updatedAt: string }

export type CategoryGroup = { id: string; label: string; items: string[] }

export const CATEGORY_GROUPS: CategoryGroup[] = [
  { id: 'yiyecek', label: 'Yiyecek ve İçecek', items: ['Restoran', 'Kafe', 'Kahve Dükkanı', 'Fırın', 'Pastane', 'Tatlıcı', 'Bar', 'Fast Food Restoranı', 'Pizza Restoranı', 'Kebapçı', 'Balık Restoranı', 'Catering Hizmeti'] },
  { id: 'alisveris', label: 'Alışveriş', items: ['Giyim Mağazası', 'Ayakkabı Mağazası', 'Elektronik Mağazası', 'Market', 'Süpermarket', 'Kuyumcu', 'Çiçekçi', 'Kitapçı', 'Mobilya Mağazası', 'Optik Mağazası', 'Oyuncak Mağazası', 'Hırdavatçı'] },
  { id: 'hizmetler', label: 'Hizmetler', items: ['Temizlik Hizmeti', 'Nakliye Şirketi', 'Tesisatçı', 'Elektrikçi', 'Çilingir', 'Kuru Temizleme', 'Fotoğrafçı', 'Matbaa', 'Bilgisayar Tamircisi', 'Telefon Tamircisi', 'Haşere Kontrol Hizmeti', 'Organizasyon Şirketi'] },
  { id: 'konaklama', label: 'Otel ve Konaklama', items: ['Otel', 'Butik Otel', 'Pansiyon', 'Apart Otel', 'Hostel', 'Tatil Köyü', 'Bungalov'] },
  { id: 'saglik', label: 'Sağlık ve Tıp', items: ['Diş Kliniği', 'Diş Hekimi', 'Özel Muayenehane', 'Poliklinik', 'Fizik Tedavi Merkezi', 'Psikolog', 'Diyetisyen', 'Göz Kliniği', 'Tıbbi Laboratuvar', 'Eczane', 'Veteriner'] },
  { id: 'guzellik', label: 'Güzellik ve Bakım', items: ['Kuaför', 'Berber', 'Güzellik Salonu', 'Tırnak Salonu', 'Cilt Bakım Merkezi', 'Epilasyon Merkezi', 'Spa', 'Masaj Salonu', 'Dövme Stüdyosu'] },
  { id: 'otomotiv', label: 'Otomotiv', items: ['Oto Servis', 'Oto Yıkama', 'Lastikçi', 'Kaporta Boya Servisi', 'Oto Ekspertiz', 'Oto Galeri', 'Oto Kiralama', 'Oto Yedek Parça Mağazası'] },
  { id: 'egitim', label: 'Eğitim', items: ['Dershane', 'Etüt Merkezi', 'Dil Okulu', 'Sürücü Kursu', 'Müzik Kursu', 'Dans Okulu', 'Anaokulu', 'Özel Ders'] },
  { id: 'emlak', label: 'Emlak ve İnşaat', items: ['Emlak Ofisi', 'Gayrimenkul Danışmanı', 'İnşaat Şirketi', 'Mimarlık Ofisi', 'İç Mimar', 'Tadilat Firması'] },
  { id: 'finans', label: 'Finans ve Sigorta', items: ['Sigorta Acentesi', 'Muhasebe Bürosu', 'Mali Müşavir', 'Finansal Danışman', 'Döviz Bürosu'] },
  { id: 'profesyonel', label: 'Profesyonel Hizmetler', items: ['Avukat', 'Hukuk Bürosu', 'Noter', 'Danışmanlık Şirketi', 'Reklam Ajansı', 'Yazılım Şirketi', 'Tercüme Bürosu', 'İnsan Kaynakları Danışmanı'] },
  { id: 'spor', label: 'Spor ve Eğlence', items: ['Spor Salonu', 'Pilates Stüdyosu', 'Yoga Stüdyosu', 'Yüzme Havuzu', 'Halı Saha', 'Kaçış Oyunu', 'Oyun Salonu', 'Düğün Salonu'] },
]

export const foldTr = (value: string) =>
  value.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim()

export type CategoryMatch = { label: string; group: string }

export function searchCategories(query: string, limit = 8, exclude: string[] = []): CategoryMatch[] {
  const q = foldTr(query)
  if (!q) return []
  const skip = new Set(exclude.map(foldTr))
  const starts: CategoryMatch[] = []
  const contains: CategoryMatch[] = []
  for (const group of CATEGORY_GROUPS) {
    for (const label of group.items) {
      const folded = foldTr(label)
      if (skip.has(folded)) continue
      if (folded.startsWith(q) || folded.split(/\s+/).some((w) => w.startsWith(q))) starts.push({ label, group: group.label })
      else if (folded.includes(q)) contains.push({ label, group: group.label })
    }
  }
  return [...starts, ...contains].slice(0, limit)
}

export const isKnownCategory = (label: string) =>
  CATEGORY_GROUPS.some((g) => g.items.some((item) => foldTr(item) === foldTr(label)))

/* ─────────────────────────── Çalışma saatleri ─────────────────────────── */

export const TIME_STEP_MINUTES = 30

export const toMinutes = (time: string) => {
  const [h, m] = time.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

export const fromMinutes = (total: number) =>
  `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`

/** 00:00 … 24:00 arası 30 dakikalık saat seçenekleri. */
export const TIME_OPTIONS: string[] = Array.from({ length: (24 * 60) / TIME_STEP_MINUTES + 1 }, (_, i) => fromMinutes(i * TIME_STEP_MINUTES))

export const defaultWeeklyHours = (): WeeklyHours =>
  WEEK_DAYS.map((_, i) => (i < 5 ? { open: true, ranges: [{ start: '09:00', end: '18:00' }] } : { open: false, ranges: [{ start: '10:00', end: '16:00' }] }))

/** Takvimin mevcut tek aralıklı ayarından (startTime/endTime/workingDays) haftalık plan üretir. */
export function weeklyHoursFromCalendar(cfg: { startTime?: string; endTime?: string; workingDays?: number[] } | null | undefined): WeeklyHours {
  if (!cfg?.startTime || !cfg?.endTime || !Array.isArray(cfg.workingDays) || cfg.workingDays.length === 0) return defaultWeeklyHours()
  const end = cfg.endTime === '00:00' ? '24:00' : cfg.endTime
  if (toMinutes(end) <= toMinutes(cfg.startTime)) return defaultWeeklyHours()
  return WEEK_DAYS.map((_, i) => ({ open: cfg.workingDays!.includes(i), ranges: [{ start: cfg.startTime!, end }] }))
}

export function validateDay(day: DayHours): string | null {
  if (!day.open) return null
  if (day.ranges.length === 0) return 'En az bir saat aralığı ekleyin.'
  const sorted = [...day.ranges].sort((a, b) => toMinutes(a.start) - toMinutes(b.start))
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i]!
    if (toMinutes(r.end) <= toMinutes(r.start)) return 'Kapanış saati açılış saatinden sonra olmalı.'
    const next = sorted[i + 1]
    if (next && toMinutes(next.start) < toMinutes(r.end)) return 'Saat aralıkları çakışmamalı.'
  }
  return null
}

export const validateWeek = (hours: WeeklyHours) => hours.map(validateDay)

export function formatDayHours(day: DayHours): string {
  if (!day.open) return 'Kapalı'
  return [...day.ranges]
    .sort((a, b) => toMinutes(a.start) - toMinutes(b.start))
    .map((r) => (r.start === '00:00' && r.end === '24:00' ? '24 saat açık' : `${r.start}–${r.end}`))
    .join(', ')
}

/**
 * Takvimin kullandığı tek aralıklı mesai ayarı için zarf: açık günlerin en erken açılışı
 * ile en geç kapanışı. Açık gün yoksa veya geçersizse null döner.
 */
export function calendarEnvelope(hours: WeeklyHours): { startTime: string; endTime: string; workingDays: number[] } | null {
  if (validateWeek(hours).some(Boolean)) return null
  const openDays = hours.map((d, i) => ({ d, i })).filter(({ d }) => d.open && d.ranges.length > 0)
  if (openDays.length === 0) return null
  let min = Infinity
  let max = -Infinity
  for (const { d } of openDays) {
    for (const r of d.ranges) {
      min = Math.min(min, toMinutes(r.start))
      max = Math.max(max, toMinutes(r.end))
    }
  }
  return { startTime: fromMinutes(min), endTime: fromMinutes(max), workingDays: openDays.map(({ i }) => i) }
}

/* ─────────────────────────── Profil ─────────────────────────── */

export const emptyBusinessProfile = (hours: WeeklyHours = defaultWeeklyHours()): BusinessProfile => ({
  name: '',
  primaryCategory: '',
  extraCategories: [],
  location: null,
  addressDirections: '',
  hours,
})

export type ProfileIssues = Partial<Record<'name' | 'primaryCategory' | 'location' | 'hours', string>>

export function validateProfile(p: BusinessProfile): ProfileIssues {
  const issues: ProfileIssues = {}
  if (!p.name.trim()) issues.name = 'İşletme adı gerekli.'
  // if (!p.primaryCategory.trim()) issues.primaryCategory = 'Bir işletme kategorisi seçin.'
  if (!p.location) issues.location = 'İşletme konumunu belirleyin.'
  const dayIssue = validateWeek(p.hours).find(Boolean)
  if (dayIssue) issues.hours = dayIssue
  else if (!p.hours.some((d) => d.open)) issues.hours = 'En az bir gün açık olmalı.'
  return issues
}

export function validateExtraBusiness(b: ExtraBusiness): ProfileIssues {
  const issues: ProfileIssues = {}
  if (!b.name.trim()) issues.name = 'İşletme adı gerekli.'
  if (!b.location) issues.location = 'İşletme konumunu belirleyin.'
  const dayIssue = validateWeek(b.hours).find(Boolean)
  if (dayIssue) issues.hours = dayIssue
  else if (!b.hours.some((d) => d.open)) issues.hours = 'En az bir gün açık olmalı.'
  return issues
}

/** Profil doluluk yüzdesi (ad, konum, adres tarifi ve çalışma saatleri). */
export function profileCompletion(p: BusinessProfile): number {
  const checks = [
    Boolean(p.name.trim()),
    // Boolean(p.primaryCategory),
    Boolean(p.location),
    Boolean(p.addressDirections.trim()),
    p.hours.some((d) => d.open) && !validateWeek(p.hours).some(Boolean),
  ]
  return Math.round((checks.filter(Boolean).length / checks.length) * 100)
}

function sanitizeHours(raw: unknown): WeeklyHours | null {
  if (!Array.isArray(raw) || raw.length !== 7) return null
  const timeRe = /^([01]\d|2[0-4]):[0-5]\d$/
  return raw.map((d) => {
    const day = d as Partial<DayHours>
    const ranges = Array.isArray(day?.ranges)
      ? day.ranges.filter((r): r is TimeRange => Boolean(r) && timeRe.test(String(r.start)) && timeRe.test(String(r.end)))
      : []
    return { open: Boolean(day?.open), ranges: ranges.length ? ranges : [{ start: '09:00', end: '18:00' }] }
  })
}

function sanitizeLocation(loc: unknown): BusinessLocation | null {
  const l = loc as Partial<BusinessLocation> | null | undefined
  if (l && Number.isFinite(Number(l.lat)) && Number.isFinite(Number(l.lng))) {
    return { lat: Number(l.lat), lng: Number(l.lng), address: String(l.address || '') }
  }
  return null
}

function sanitizeExtraBusinesses(raw: unknown, fallbackHours: WeeklyHours): ExtraBusiness[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((x): x is Partial<ExtraBusiness> => Boolean(x) && typeof x === 'object')
    .map((x, idx) => ({
      id: typeof x.id === 'string' && x.id.trim() ? x.id : `biz-${idx + 1}`,
      name: typeof x.name === 'string' ? x.name : '',
      location: sanitizeLocation(x.location),
      addressDirections: typeof x.addressDirections === 'string' ? x.addressDirections : '',
      hours: sanitizeHours(x.hours) ?? fallbackHours.map((d) => ({ open: d.open, ranges: d.ranges.map((r) => ({ ...r })) })),
    }))
}

export function parseStoredProfile(raw: string | null): BusinessProfile | null {
  if (!raw) return null
  try {
    const data = JSON.parse(raw) as Partial<BusinessProfile>
    const hours = sanitizeHours(data.hours)
    if (!hours) return null
    const extraBusinesses = sanitizeExtraBusinesses(data.extraBusinesses, hours)
    return {
      name: typeof data.name === 'string' ? data.name : '',
      primaryCategory: typeof data.primaryCategory === 'string' ? data.primaryCategory : '',
      extraCategories: Array.isArray(data.extraCategories) ? data.extraCategories.filter((c): c is string => typeof c === 'string') : [],
      location: sanitizeLocation(data.location),
      addressDirections: typeof data.addressDirections === 'string' ? data.addressDirections : '',
      hours,
      ...(extraBusinesses.length > 0 ? { extraBusinesses } : {}),
      updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : undefined,
    }
  } catch {
    return null
  }
}

export function parseStoredOfferings(raw: string | null): OfferingItem[] {
  if (!raw) return []
  try {
    const data = JSON.parse(raw)
    if (!Array.isArray(data)) return []
    return data
      .filter((x) => x && typeof x.id === 'string' && typeof x.title === 'string')
      .map((x) => ({
        id: x.id,
        kind: x.kind === 'urun' ? 'urun' : 'hizmet',
        title: String(x.title),
        content: String(x.content || ''),
        updatedAt: String(x.updatedAt || ''),
      }))
  } catch {
    return []
  }
}

/** Profilin zorunlu alanları (ad, konum, çalışma saatleri) dolu mu? */
export function isBusinessProfileFilled(p: BusinessProfile | null | undefined): boolean {
  if (!p) return false
  return Object.keys(validateProfile(p)).length === 0
}

/**
 * Yalnızca yerel geliştirme ortamında (localhost / 127.0.0.1) profil henüz
 * doldurulmamışsa kullanılan Online Emlaktan örnek/seed profili.
 * Canlı (production) ve test ortamlarında devreye girmez.
 */
const ONLINE_EMLAKTAN_HOURS: WeeklyHours = WEEK_DAYS.map((_, i) =>
  i < 6
    ? { open: true, ranges: [{ start: '09:00', end: '18:00' }] }
    : { open: false, ranges: [{ start: '10:00', end: '16:00' }] }
)

export const ONLINE_EMLAKTAN_LOCAL_SEED: BusinessProfile = {
  name: 'Online Emlaktan — Merkez',
  primaryCategory: 'Emlak Ofisi',
  extraCategories: [],
  location: {
    lat: 39.93021,
    lng: 32.87358,
    address: 'Fakülteler Mahallesi, Cemal Gürsel Caddesi No: 57/B, Çankaya / Ankara',
  },
  addressDirections:
    'Fakülteler Mah. Cemal Gürsel Cad. No: 57/B, Çankaya / Ankara · Tel: +90 312 911 60 30',
  hours: ONLINE_EMLAKTAN_HOURS,
  extraBusinesses: [
    {
      id: 'online-emlaktan-sube',
      name: 'Online Emlaktan — Yıldızevler Şube',
      location: {
        lat: 39.8752,
        lng: 32.8609,
        address: 'Yıldızevler Mahallesi, 712. Sokak No: 5 Kat: 4 Daire: 8, Çankaya / Ankara',
      },
      addressDirections:
        'Yıldızevler Mah. 712. Sk. No: 5 Kat: 4 Daire: 8, 06550 Çankaya / Ankara · Tel: +90 312 911 60 30',
      hours: ONLINE_EMLAKTAN_HOURS,
    },
  ],
}

function isLocalDevSeedHost(): boolean {
  if (typeof window === 'undefined') return false
  if (process.env.NODE_ENV !== 'development') return false
  const host = window.location.hostname
  return host === 'localhost' || host === '127.0.0.1'
}

const PROFILE_KEY = 'axamaz.business-profile.v1'
const OFFERINGS_KEY = 'axamaz.business-offerings.v1'
const scoped = (key: string, scope?: string | null) => (scope ? `${key}:${scope}` : key)

const safeStorage = (): Storage | null => {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

export const loadSavedBusinessProfile = (scope?: string | null): BusinessProfile | null =>
  parseStoredProfile(safeStorage()?.getItem(scoped(PROFILE_KEY, scope)) ?? null)

export const loadBusinessProfile = (scope?: string | null): BusinessProfile | null => {
  const stored = loadSavedBusinessProfile(scope)
  if (stored) return stored
  if (isLocalDevSeedHost()) return ONLINE_EMLAKTAN_LOCAL_SEED
  return null
}
export const saveBusinessProfile = (profile: BusinessProfile, scope?: string | null) => {
  const next = { ...profile, updatedAt: new Date().toISOString() }
  try { safeStorage()?.setItem(scoped(PROFILE_KEY, scope), JSON.stringify(next)) } catch { /* depolama dolu/kapalı */ }
  return next
}

async function requestBusinessProfile(init?: RequestInit): Promise<BusinessProfile | null> {
  let response: Response
  try {
    response = await fetch('/api/admin/settings/business-profile', { credentials: 'include', ...init })
  } catch (error) {
    console.error('İşletme bilgileri sunucusuna ulaşılamadı:', error)
    throw new Error('İşletme bilgileri sunucusuna ulaşılamıyor.')
  }
  let data: unknown
  try {
    data = await response.json()
  } catch (error) {
    console.error('İşletme bilgileri yanıtı okunamadı:', error)
    throw new Error('İşletme bilgileri sunucusunun yanıtı okunamadı.')
  }
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
      ? data.error : 'İşletme bilgileri sunucuya bağlanamadı.'
    throw new Error(message)
  }
  if (!data || typeof data !== 'object' || !('profile' in data)) throw new Error('İşletme bilgileri okunamadı.')
  if (data.profile === null) return null
  const profile = parseStoredProfile(JSON.stringify(data.profile))
  if (!profile) throw new Error('İşletme bilgileri okunamadı.')
  return profile
}

export async function loadSharedBusinessProfile(scope?: string | null): Promise<BusinessProfile | null> {
  const remote = await requestBusinessProfile()
  if (remote) return remote
  const local = scope ? loadSavedBusinessProfile(scope) : null
  if (!local || !isBusinessProfileFilled(local)
    || (local.extraBusinesses || []).some((unit) => Object.keys(validateExtraBusiness(unit)).length > 0)) return null
  return requestBusinessProfile({
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile: local, onlyIfMissing: true }),
  })
}

export async function saveSharedBusinessProfile(profile: BusinessProfile): Promise<BusinessProfile> {
  const saved = await requestBusinessProfile({
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profile }),
  })
  if (!saved) throw new Error('İşletme bilgileri kaydedilemedi.')
  return saved
}
export const loadOfferings = (scope?: string | null) => parseStoredOfferings(safeStorage()?.getItem(scoped(OFFERINGS_KEY, scope)) ?? null)
export const saveOfferings = (items: OfferingItem[], scope?: string | null) => {
  try { safeStorage()?.setItem(scoped(OFFERINGS_KEY, scope), JSON.stringify(items)) } catch { /* depolama dolu/kapalı */ }
}

/* ─────────────────────────── Personel mesai yardımcıları ─────────────────────────── */

export const dateKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const atNoon = (key: string) => new Date(`${key}T12:00:00`)
export const addDaysKey = (key: string, days: number) => {
  const d = atNoon(key)
  d.setDate(d.getDate() + days)
  return dateKey(d)
}
export const mondayOf = (key: string) => {
  const d = atNoon(key)
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return dateKey(d)
}
export const monthBounds = (key: string) => {
  const d = atNoon(key)
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  return { start: `${key.slice(0, 7)}-01`, end: `${key.slice(0, 7)}-${String(last).padStart(2, '0')}` }
}
export const weekdayIndex = (key: string) => (atNoon(key).getDay() + 6) % 7

export type ShiftLike = { id: string; userId: string; date: string; startTime: string; endTime: string }
export type StaffWeekSummary = { days: number[]; startTime: string; endTime: string; shiftIds: Record<number, string> }

/** Bir çalışanın verilen haftadaki mesailerini gün listesi ve en sık kullanılan saat aralığıyla özetler. */
export function summarizeStaffWeek(shifts: ShiftLike[], userId: string, weekStart: string): StaffWeekSummary | null {
  const weekEnd = addDaysKey(weekStart, 6)
  const mine = shifts.filter((s) => s.userId === userId && s.date >= weekStart && s.date <= weekEnd)
  if (mine.length === 0) return null
  const counts = new Map<string, number>()
  const shiftIds: Record<number, string> = {}
  for (const s of mine) {
    const k = `${s.startTime.slice(0, 5)}-${s.endTime.slice(0, 5)}`
    counts.set(k, (counts.get(k) || 0) + 1)
    shiftIds[weekdayIndex(s.date)] = s.id
  }
  const [top] = [...counts.entries()].sort((a, b) => b[1] - a[1])
  const [startTime, endTime] = (top?.[0] || '09:00-18:00').split('-') as [string, string]
  const days = Object.keys(shiftIds).map(Number).sort((a, b) => a - b)
  return { days, startTime, endTime, shiftIds }
}

/** Sunucudaki takvim sütunu kuralıyla aynı: açık tercih varsa o, yoksa çalışan rolü (calisan/hekim). */
export const isOnCalendar = (u: { role: string; active?: boolean; staffPermissions?: { showOnCalendar?: boolean } }) => {
  if (u.active === false) return false
  const pref = u.staffPermissions?.showOnCalendar
  if (typeof pref === 'boolean') return pref
  return u.role === 'calisan' || u.role === 'hekim'
}

export const formatDayList = (days: number[]) => (days.length ? days.map((d) => WEEK_DAYS_SHORT[d]).join(', ') : 'Gün yok')
