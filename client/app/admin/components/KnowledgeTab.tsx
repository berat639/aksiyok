'use client'
import { useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from 'react'
import { Globe, MessageCircle, PhoneIncoming, PhoneOutgoing, Workflow } from 'lucide-react'
import FlowBuilder from './FlowBuilder'
import VoiceAiSettings from './VoiceAiSettings'
import ConfirmModal from './ConfirmModal'
import InfoTooltip from './ui/InfoTooltip'
import KnowledgeDocList, { PAGE_SIZES, type SortDir, type SortKey, type ViewMode } from './knowledge/KnowledgeDocList'
import KnowledgeDocPreview from './knowledge/KnowledgeDocPreview'
import { useBackdropDismiss } from '../../../hooks/useBackdropDismiss'
import { PhoneMaskedInput, normalizeTrPhone } from '@/lib/phone-mask'
import { TERM_LABELS } from '@/lib/ui-glossary'
import {
  CONTENT_MAX, TITLE_MAX,
  cleanContent, cleanTitle, isCompleteTrPhone, mapServerError, maskContent, maskTitle,
  matchesSearch, validateContent, validateTitle,
  type CallDirection, type FieldKey,
} from '@/lib/knowledge-input-rules'
import d from '../../../styles/clinic-depth.module.css'
import s from './knowledge/KnowledgeTab.module.css'

// ── Types ─────────────────────────────────────────────────────────────────────

export interface KnowledgeDoc {
  id: string
  category: string
  title: string
  content: string
  callDirection: CallDirection
  active: boolean
  embeddedAt: string
  createdAt: string
  updatedAt: string
}

export interface CategoryDef {
  id: string
  slug: string
  label: string
  icon: string
  color: string
  sortOrder: number
}

type Errors = Partial<Record<FieldKey | 'form', string>>

interface SaveData {
  category: string
  title: string
  content: string
  callDirection: CallDirection
  active: boolean
  file?: File | null
}

// ── Small shared pieces ───────────────────────────────────────────────────────

function FieldError({ message }: { message?: string }) {
  return message ? <div className={s.error} role="alert">{message}</div> : null
}

function Counter({ value, max }: { value: number; max: number }) {
  return <span className={`${s.counter} ${value >= max ? s.counterWarn : ''}`}>{value.toLocaleString('tr-TR')}/{max.toLocaleString('tr-TR')}</span>
}

function ModalShell({ icon, title, subtitle, onClose, onSubmit, children, footer }: {
  icon: string; title: string; subtitle: string; onClose: () => void; onSubmit: (e: React.FormEvent) => void
  children: React.ReactNode; footer: React.ReactNode
}) {
  const backdropDismiss = useBackdropDismiss(onClose)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className={d.backdrop} {...backdropDismiss}>
      <form role="dialog" aria-modal="true" className={`${d.modal} ${s.modalForm}`} onSubmit={onSubmit} onClick={e => e.stopPropagation()} noValidate>
        <div className={s.modalHead}>
          <div className={s.row} style={{ flexWrap: 'nowrap' }}>
            <div className={s.modalIcon}>{icon}</div>
            <div>
              <h2 className={s.modalTitle}>{title}</h2>
              <div className={s.sub}>{subtitle}</div>
            </div>
          </div>
          <button type="button" className={d.btn} onClick={onClose} aria-label="Kapat">✕</button>
        </div>
        <div className={s.modalBody}>{children}</div>
        <div className={s.modalFoot}>{footer}</div>
      </form>
    </div>
  )
}

function Segment<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T
  options: { value: T; label: string; icon?: ReactNode; title?: string }[]
  onChange: (v: T) => void
  label: string
}) {
  return (
    <div className={d.segmentTrack} role="group" aria-label={label}>
      {options.map(o => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          className={value === o.value ? d.segmentActive : d.segment}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  )
}

// ── Doc modal ─────────────────────────────────────────────────────────────────

interface DocModalProps {
  doc: Partial<KnowledgeDoc> | null
  onClose: () => void
  onSave: (data: SaveData) => Promise<{ field: FieldKey | 'form'; message: string } | null>
  saving: boolean
}

function DocModal({ doc, onClose, onSave, saving }: DocModalProps) {
  const isEdit = !!doc?.id
  const [title, setTitle] = useState(doc?.title || '')
  const [content, setContent] = useState(doc?.content || '')
  const [active, setActive] = useState(doc?.active !== false)
  const [errors, setErrors] = useState<Errors>({})

  const contentCheck = validateContent(content)
  const titleOk = validateTitle(title).ok
  const canSave = !saving && titleOk && contentCheck.ok

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const next: Errors = {}
    const t = validateTitle(title); if (!t.ok) next.title = t.error
    if (!contentCheck.ok) next.content = contentCheck.error
    setErrors(next)
    if (Object.keys(next).length) return
    const result = await onSave({
      category: doc?.category || 'genel',
      title: cleanTitle(title),
      content: cleanContent(content),
      callDirection: 'both',
      active,
      file: null,
    })
    if (result) setErrors({ [result.field]: result.message })
  }

  return (
    <ModalShell
      icon={isEdit ? '✏️' : '📄'}
      title={isEdit ? 'Belge Düzenle' : 'Yeni Belge Ekle'}
      subtitle="Gelen arama, giden arama, web ve WhatsApp kanallarında ortak kullanılır"
      onClose={onClose}
      onSubmit={submit}
      footer={(
        <>
          <button type="button" className={d.btn} onClick={onClose} disabled={saving}>İptal</button>
          <button type="submit" className={d.btnPrimary} disabled={!canSave}>
            {saving ? 'Kaydediliyor…' : 'Kaydet'}
          </button>
        </>
      )}
    >
      <div className={d.subcard} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <label className={s.field}>
          <span className={s.label}>Başlık <Counter value={title.length} max={TITLE_MAX} /></span>
          <input className={`${d.input} ${errors.title ? s.inputError : ''}`} value={title} maxLength={TITLE_MAX} placeholder="Örn: Mayıs 2026 Kampanyası"
            onChange={e => { setTitle(maskTitle(e.target.value)); setErrors(p => ({ ...p, title: undefined })) }} aria-invalid={!!errors.title} />
          <FieldError message={errors.title} />
        </label>

        <label className={s.field}>
          <span className={s.label}>
            İçerik
            <InfoTooltip title="Bu metin ne işe yarar?">
              Yapay zeka asistan; gelen arama, giden arama, web ve WhatsApp kanallarının tümünde bu metni okuyarak bilgi verir. Fiyat, çalışma saati, kampanya gibi bilgileri açık ve kısa yazın.
            </InfoTooltip>
            <Counter value={content.length} max={CONTENT_MAX} />
          </span>
          <textarea className={`${d.input} ${s.textarea} ${errors.content ? s.inputError : ''}`} value={content} rows={5}
            placeholder="Bilgi bankasına eklemek istediğiniz içeriği buraya yazın…"
            onChange={e => { setContent(maskContent(e.target.value)); setErrors(p => ({ ...p, content: undefined })) }} aria-invalid={!!errors.content} />
          {!contentCheck.ok && content.length > 0 && !errors.content && <div className={s.hint}>{contentCheck.hint}</div>}
          <FieldError message={errors.content} />
        </label>

        <div className={s.switchRow}>
          <button type="button" role="switch" aria-checked={active} className={d.switch} onClick={() => setActive(!active)} aria-label="Aktif durumu" />
          <span>{active ? 'Aktif — asistan tüm kanallarda bu belgeyi kullanır' : 'Pasif — asistan bu belgeyi kullanmaz'}</span>
        </div>
        <FieldError message={errors.form} />
      </div>
    </ModalShell>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

type ConfirmState =
  | { kind: 'doc'; doc: KnowledgeDoc }
  | { kind: 'bulkDelete' }
  | { kind: 'reindex' }
  | { kind: 'switchDirection'; next: 'inbound' | 'outbound' | 'web' | 'whatsapp' }

const URL_KEYS = ['kb_q', 'kb_dir', 'kb_sort', 'kb_order', 'kb_page', 'kb_size'] as const

type WhatsAppAvailability = 'checking' | 'connected' | 'disconnected' | 'unavailable'

function useWhatsAppAvailability(selected: boolean) {
  const [status, setStatus] = useState<WhatsAppAvailability>('checking')
  useEffect(() => {
    if (!selected) {
      setStatus('checking')
      return
    }
    const controller = new AbortController()
    let checking = false
    const check = async () => {
      if (checking || document.hidden) return
      checking = true
      try {
        const response = await fetch('/api/admin/flow/whatsapp-availability', { cache: 'no-store', signal: controller.signal })
        if (!response.ok) throw new Error()
        const data = await response.json()
        if (!controller.signal.aborted) setStatus(data.connected === true ? 'connected' : 'disconnected')
      } catch {
        if (!controller.signal.aborted) setStatus('unavailable')
      } finally {
        checking = false
      }
    }
    void check()
    const timer = window.setInterval(check, 15000)
    window.addEventListener('focus', check)
    window.addEventListener('clinic:whatsapp-status-changed', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
      window.removeEventListener('clinic:whatsapp-status-changed', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [selected])
  return status
}

export default function KnowledgeTab({ canManageWhatsApp = false }: { canManageWhatsApp?: boolean }) {
  const [docs, setDocs] = useState<KnowledgeDoc[]>([])
  const [totalEmbedded, setTotalEmbedded] = useState(0)
  const [needsReindexCount, setNeedsReindexCount] = useState(0)
  const [reindexProgress, setReindexProgress] = useState<{ processed: number; total: number } | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [modal, setModal] = useState<{ open: boolean; doc: Partial<KnowledgeDoc> | null }>({ open: false, doc: null })
  const [saving, setSaving] = useState(false)
  const [reindexing, setReindexing] = useState(false)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [preview, setPreview] = useState<KnowledgeDoc | null>(null)
  const [confirm, setConfirm] = useState<ConfirmState | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null)

  // Liste durumu (URL'de saklanır)
  const [searchInput, setSearchInput] = useState('')
  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('updatedAt')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0])
  const [view, setView] = useState<ViewMode>('list')
  const [urlReady, setUrlReady] = useState(false)

  const [outboundCallerId, setOutboundCallerId] = useState('08503096119')
  const [flowDirection, setFlowDirection] = useState<'inbound' | 'outbound' | 'web' | 'whatsapp'>('inbound')
  const [flowDirty, setFlowDirty] = useState(false)

  const requestFlowDirectionChange = useCallback(
    (next: 'inbound' | 'outbound' | 'web' | 'whatsapp') => {
      if (next === flowDirection) return
      if (flowDirty) {
        setConfirm({ kind: 'switchDirection', next })
        return
      }
      setFlowDirection(next)
    },
    [flowDirection, flowDirty],
  )

  const whatsappStatus = useWhatsAppAvailability(flowDirection === 'whatsapp')
  const whatsappLocked = flowDirection === 'whatsapp' && whatsappStatus !== 'connected'
  const whatsappNotice = whatsappStatus === 'checking' ? 'WhatsApp bağlantısı kontrol ediliyor…'
    : whatsappStatus === 'unavailable' ? 'WhatsApp bağlantısı kontrol edilemedi.' : 'WhatsApp bağlı değil'
  useEffect(() => {
    if (window.location.hash === '#whatsapp-akisi') {
      setFlowDirection('whatsapp')
      document.getElementById('whatsapp-akisi')?.scrollIntoView({ block: 'start' })
    }
  }, [])

  // Dış arama
  const [callModalOpen, setCallModalOpen] = useState(false)
  const [callPhone, setCallPhone] = useState('')
  const [calling, setCalling] = useState(false)
  const [callErrors, setCallErrors] = useState<Errors>({})

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showToast = useCallback((msg: string, type: 'success' | 'error' = 'success') => {
    setToast({ msg, type })
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), 3500)
  }, [])

  // URL ve tercih okuma (yalnızca ilk açılışta)
  useEffect(() => {
    const p = new URLSearchParams(window.location.search)
    const q = p.get('kb_q') ?? ''
    setSearchInput(q); setQuery(q)
    const sort = p.get('kb_sort')
    if (sort === 'title' || sort === 'updatedAt' || sort === 'active') setSortKey(sort)
    if (p.get('kb_order') === 'asc') setSortDir('asc')
    const size = Number(p.get('kb_size'))
    if ((PAGE_SIZES as readonly number[]).includes(size)) setPageSize(size)
    setPage(Math.max(1, Number(p.get('kb_page')) || 1))
    try {
      const stored = window.localStorage.getItem('kb_view')
      if (stored === 'cards' || stored === 'list') setView(stored)
    } catch { /* tercih okunamadı */ }
    setUrlReady(true)
  }, [])

  // URL yazma
  useEffect(() => {
    if (!urlReady) return
    const p = new URLSearchParams(window.location.search)
    URL_KEYS.forEach(k => p.delete(k))
    p.delete('kb_cat')
    if (query) p.set('kb_q', query)
    if (sortKey !== 'updatedAt') p.set('kb_sort', sortKey)
    if (sortDir !== 'desc') p.set('kb_order', sortDir)
    if (page > 1) p.set('kb_page', String(page))
    if (pageSize !== PAGE_SIZES[0]) p.set('kb_size', String(pageSize))
    const qs = p.toString()
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`)
  }, [urlReady, query, sortKey, sortDir, page, pageSize])

  // Arama gecikmesi (300 ms)
  useEffect(() => {
    const t = setTimeout(() => { setQuery(prev => { if (prev !== searchInput.trim()) setPage(1); return searchInput.trim() }) }, 300)
    return () => clearTimeout(t)
  }, [searchInput])

  const changeView = (v: ViewMode) => {
    setView(v)
    try { window.localStorage.setItem('kb_view', v) } catch { /* yok say */ }
  }

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const r = await fetch('/api/knowledge')
      if (!r.ok) {
        const result = await r.json().catch(() => ({})) as { error?: string }
        throw new Error(result.error || 'Bilgi bankası yüklenemedi')
      }
      const data = await r.json()
      const rawDocs = Array.isArray(data.docs) ? (data.docs as KnowledgeDoc[]) : []
      setDocs(rawDocs)
      setTotalEmbedded(data.totalEmbedded || 0)
      setNeedsReindexCount(data.needsReindex || 0)
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Bilgi bankası yüklenemedi')
    }
    setLoading(false)
  }, [])

  const fetchOutboundCallerId = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/settings/assistants')
      if (res.ok) {
        const data = await res.json() as { outbound?: { callerId?: string }; settings?: { outbound?: { callerId?: string } } }
        const cid = data?.settings?.outbound?.callerId ?? data?.outbound?.callerId
        if (cid) {
          setOutboundCallerId(normalizeTrPhone(cid))
          return
        }
      }
      const callerRes = await fetch('/api/admin/settings/outbound-caller-id')
      if (callerRes.ok) {
        const callerData = await callerRes.json() as { callerId?: string }
        if (callerData.callerId) setOutboundCallerId(normalizeTrPhone(callerData.callerId))
      }
    } catch { /* varsayılanlar kalır */ }
  }, [])

  useEffect(() => { load(); void fetchOutboundCallerId() }, [load, fetchOutboundCallerId])

  useEffect(() => {
    const onSettingsUpdated = (event: Event) => {
      const nextCid = (event as CustomEvent)?.detail?.outbound?.callerId
      if (typeof nextCid === 'string' && nextCid.trim()) {
        setOutboundCallerId(normalizeTrPhone(nextCid))
      }
    }
    window.addEventListener('clinic:assistant-settings-updated', onSettingsUpdated)
    return () => window.removeEventListener('clinic:assistant-settings-updated', onSettingsUpdated)
  }, [])

  // Süz → sırala → sayfala
  const filtered = useMemo(() => {
    const rows = docs.filter(doc => !query || matchesSearch(`${doc.title} ${doc.content}`, query))
    const mul = sortDir === 'asc' ? 1 : -1
    const collator = new Intl.Collator('tr-TR')
    return [...rows].sort((a, b) => {
      switch (sortKey) {
        case 'title': return collator.compare(a.title, b.title) * mul
        case 'active': return (Number(a.active) - Number(b.active)) * mul
        default: return (new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime()) * mul
      }
    })
  }, [docs, query, sortKey, sortDir])

  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize))
  const currentPage = Math.min(page, pageCount)
  const pageDocs = filtered.slice((currentPage - 1) * pageSize, currentPage * pageSize)
  useEffect(() => { if (!loading && page !== currentPage) setPage(currentPage) }, [loading, page, currentPage])

  const onSort = (key: SortKey) => {
    if (key === sortKey) setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'))
    else { setSortKey(key); setSortDir(key === 'updatedAt' ? 'desc' : 'asc') }
    setPage(1)
  }

  const hasFilters = !!query
  const clearFilters = () => { setSearchInput(''); setQuery(''); setPage(1) }

  // ── CRUD ───────────────────────────────────────────────────────────────────
  const handleSave = async (data: SaveData): Promise<{ field: FieldKey | 'form'; message: string } | null> => {
    setSaving(true)
    try {
      const isEdit = !!modal.doc?.id
      let r: Response
      if (data.file && !isEdit) {
        const formData = new FormData()
        formData.append('file', data.file)
        formData.append('category', data.category)
        formData.append('title', data.title)
        formData.append('callDirection', data.callDirection)
        formData.append('active', String(data.active))
        r = await fetch('/api/knowledge/upload', { method: 'POST', body: formData })
      } else {
        const { file: _unused, ...payload } = data
        r = await fetch(isEdit ? `/api/knowledge/${modal.doc!.id}` : '/api/knowledge', {
          method: isEdit ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
      }
      const resData = await r.json().catch(() => ({})) as { error?: string }
      if (!r.ok) {
        setSaving(false)
        return mapServerError(r.status, resData.error || 'Kayıt başarısız')
      }
      setModal({ open: false, doc: null })
      setPreview(null)
      await load()
      showToast(isEdit ? '✅ Belge güncellendi ve bilgi bankasına yeniden işlendi' : data.file ? '✅ Dosya yüklendi ve bilgi bankasına işlendi' : '✅ Belge eklendi ve bilgi bankasına işlendi')
    } catch {
      setSaving(false)
      return { field: 'form', message: 'Sunucuya ulaşılamadı. Bağlantınızı kontrol edip tekrar deneyin.' }
    }
    setSaving(false)
    return null
  }

  const removeDocs = async (ids: string[]) => {
    const results = await Promise.allSettled(ids.map(id => fetch(`/api/knowledge/${id}`, { method: 'DELETE' }).then(r => { if (!r.ok) throw new Error() })))
    const okIds = ids.filter((_, i) => results[i].status === 'fulfilled')
    setDocs(prev => prev.filter(x => !okIds.includes(x.id)))
    setSelected(prev => { const n = new Set(prev); okIds.forEach(id => n.delete(id)); return n })
    setPreview(prev => (prev && okIds.includes(prev.id) ? null : prev))
    if (okIds.length === ids.length) showToast(`🗑 ${okIds.length} belge silindi`)
    else showToast(`${ids.length - okIds.length} belge silinemedi`, 'error')
  }

  const handleToggle = async (id: string) => {
    setTogglingId(id)
    try {
      const r = await fetch(`/api/knowledge/${id}/toggle`, { method: 'PATCH' })
      if (!r.ok) throw new Error()
      const data = await r.json()
      setDocs(prev => prev.map(x => (x.id === id ? { ...x, active: data.doc.active } : x)))
      setPreview(prev => (prev && prev.id === id ? { ...prev, active: data.doc.active } : prev))
    } catch {
      showToast('Durum değiştirilemedi', 'error')
    }
    setTogglingId(null)
  }

  const bulkSetActive = async (target: boolean) => {
    const ids = docs.filter(x => selected.has(x.id) && x.active !== target).map(x => x.id)
    if (ids.length === 0) { showToast(target ? 'Seçili belgeler zaten aktif' : 'Seçili belgeler zaten pasif'); return }
    const results = await Promise.allSettled(ids.map(id => fetch(`/api/knowledge/${id}/toggle`, { method: 'PATCH' }).then(r => { if (!r.ok) throw new Error() })))
    const failed = results.filter(r => r.status === 'rejected').length
    await load()
    if (failed === 0) showToast(`✅ ${ids.length} belge ${target ? 'aktif' : 'pasif'} yapıldı`)
    else showToast(`${failed} belgenin durumu değiştirilemedi`, 'error')
  }

  const handleReindex = async () => {
    setReindexing(true)
    setReindexProgress({ processed: 0, total: docs.length })
    try {
      const r = await fetch('/api/knowledge/reindex', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ async: docs.length > 8 }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok || data.error) throw new Error(data.error || `Yeniden işleme başarısız (${r.status})`)
      if (data.background) {
        for (let poll = 0; poll < 120; poll++) {
          await new Promise(res => setTimeout(res, 1000))
          const sr = await fetch('/api/knowledge/reindex/status')
          if (!sr.ok) break
          const sdata = await sr.json()
          setReindexProgress({ processed: sdata.processed || 0, total: sdata.total || docs.length })
          if (sdata.status === 'completed' || sdata.status === 'failed' || sdata.status === 'idle') {
            await load()
            if (sdata.status === 'failed') throw new Error(sdata.error || 'Yeniden işleme tamamlanamadı')
            showToast(`✅ ${sdata.success || 0} belge yeniden işlendi${sdata.skipped ? ` (${sdata.skipped} değişmeyen atlandı)` : ''}`)
            break
          }
        }
      } else {
        await load()
        showToast(`✅ ${data.results?.success || 0} belge yeniden işlendi${data.results?.skipped ? ` (${data.results.skipped} değişmeyen atlandı)` : ''}`)
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Yeniden işleme başarısız', 'error')
    }
    setReindexing(false)
    setReindexProgress(null)
  }

  // ── Dış arama ──────────────────────────────────────────────────────────────
  const handleOutboundCall = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!isCompleteTrPhone(callPhone)) { setCallErrors({ phone: 'Telefon numarasını 11 hane olacak şekilde tam girin.' }); return }
    setCalling(true)
    setCallErrors({})
    try {
      const res = await fetch('/api/admin/calls/outbound', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: callPhone, to: callPhone }),
      })
      if (res.ok) {
        showToast('📞 Arama başlatıldı')
        setCallModalOpen(false)
        setCallPhone('')
      } else {
        const data = await res.json().catch(() => ({})) as { error?: string }
        setCallErrors({ phone: data.error || 'Arama başlatılamadı' })
      }
    } catch { setCallErrors({ phone: 'Sunucuya ulaşılamadı. Tekrar deneyin.' }) }
    setCalling(false)
  }

  const toggleSelect = (id: string) => setSelected(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const toggleAll = (ids: string[], on: boolean) => setSelected(prev => { const n = new Set(prev); ids.forEach(id => (on ? n.add(id) : n.delete(id))); return n })

  const processedLabel = `${totalEmbedded}/${docs.length}`

  const confirmProps = (() => {
    if (!confirm) return null
    switch (confirm.kind) {
      case 'doc': return { title: 'Belgeyi sil', message: `“${confirm.doc.title}” belgesi kalıcı olarak silinecek. Devam edilsin mi?`, variant: 'danger' as const, confirmText: 'Evet, sil', run: () => removeDocs([confirm.doc.id]) }
      case 'bulkDelete': return { title: 'Seçili belgeleri sil', message: `${selected.size} belge kalıcı olarak silinecek. Devam edilsin mi?`, variant: 'danger' as const, confirmText: 'Evet, sil', run: () => removeDocs([...selected]) }
      case 'reindex': return { title: 'Belgeleri yeniden işle', message: `${docs.length} belgenin tamamı bilgi bankasına yeniden işlenecek. Değişmeyen belgeler atlanır. Devam edilsin mi?`, variant: 'primary' as const, confirmText: 'Yeniden işle', run: handleReindex }
      case 'switchDirection':
        return {
          title: 'Kaydedilmemiş Akış Değişiklikleri',
          message: 'Bu kanaldaki konuşma akışında kaydedilmemiş değişiklikler var. Kanalı değiştirirseniz kaydedilmemiş düzenlemeler silinecektir. Devam etmek istiyor musunuz?',
          variant: 'danger' as const,
          confirmText: 'Kaydetmeden Değiştir',
          run: () => {
            setFlowDirty(false)
            setFlowDirection(confirm.next)
          },
        }
    }
  })()

  // ── Render ─────────────────────────────────────────────────────────────────
  const flowOptions = [
    { value: 'inbound' as const, label: TERM_LABELS.inbound, icon: <PhoneIncoming size={14} />, title: `${TERM_LABELS.inbound} (Telefon Santral)` },
    { value: 'outbound' as const, label: TERM_LABELS.outbound, icon: <PhoneOutgoing size={14} />, title: `${TERM_LABELS.outbound} (Telefon Anket)` },
    { value: 'web' as const, label: 'Web Asistanı', icon: <Globe size={14} />, title: 'Web Sesli Asistan' },
    { value: 'whatsapp' as const, label: 'WhatsApp', icon: <MessageCircle size={14} />, title: 'WhatsApp Asistanı' },
  ]

  return (
    <div className={s.root}>
      {toast && <div className={`${s.toast} ${toast.type === 'success' ? s.toastOk : s.toastErr}`} role="status">{toast.msg}</div>}

      {/* Başlık ve araç çubuğu */}
      <div className={`${d.card} ${s.stack}`}>
        <div className={s.spread}>
          <div>
            <h2 className={s.h2}>🧠 Bilgi Bankası ve Yapay Zeka Akışları</h2>
            <p className={s.sub}>Gelen arama, giden arama, web ve WhatsApp asistanları için ortak bilgi belgeleri, karşılama mesajları ve senaryolar</p>
          </div>
          <div className={s.row}>
            {!loading && !loadError && (
              <span className={s.total}>
                <span className={s.totalNum}>{processedLabel}</span> işlendi
                {needsReindexCount > 0 && <span>· {needsReindexCount} bekliyor</span>}
              </span>
            )}
            <button type="button" className={d.btnMint} onClick={() => setConfirm({ kind: 'reindex' })} disabled={reindexing || docs.length === 0}>
              {reindexing ? (reindexProgress ? `⏳ İşleniyor (${reindexProgress.processed}/${reindexProgress.total})…` : '⏳ İşleniyor…') : '🔄 Tümünü yeniden işle'}
            </button>
            <InfoTooltip title="Yeniden işleme nedir?">
              Belgeler yapay zekanın arayabileceği biçime dönüştürülerek bilgi bankasına işlenir. Yapay zeka ayarı değiştiyse veya “bekliyor” görünen belge varsa yeniden işleyin; değişmeyen belgeler atlanır.
            </InfoTooltip>
            <button type="button" className={d.btnPrimary} onClick={() => setModal({ open: true, doc: null })}>+ Yeni Belge</button>
            <button type="button" className={d.btnPale} onClick={() => { setCallErrors({}); setCallModalOpen(true) }}>📞 Yapay Zeka ile Ara</button>
          </div>
        </div>

        <div className={s.row} style={{ paddingTop: 10, borderTop: '1px solid var(--pc-border)' }}>
          <div className={s.searchWrap}>
            <span className={s.searchIcon}>🔍</span>
            <input className={`${d.input} ${s.searchInput}`} value={searchInput} onChange={e => setSearchInput(e.target.value)} placeholder="Belge başlığı veya içeriğinde ara…" aria-label="Belge ara" />
          </div>
          <div style={{ marginLeft: 'auto' }}>
            <Segment value={view} onChange={changeView} label="Görünüm" options={[{ value: 'list', label: '☰ Liste' }, { value: 'cards', label: '▦ Kart' }]} />
          </div>
        </div>
      </div>

      <div className={s.cols}>
        {/* Sol: belgeler */}
        <div className={s.stack}>
          {selected.size > 0 && (
            <div className={s.bulkBar}>
              <span>{selected.size} belge seçili</span>
              <button type="button" className={d.btnMint} onClick={() => bulkSetActive(true)}>Aktif yap</button>
              <button type="button" className={d.btn} onClick={() => bulkSetActive(false)}>Pasif yap</button>
              <button type="button" className={s.btnDanger} onClick={() => setConfirm({ kind: 'bulkDelete' })}>🗑 Sil</button>
              <button type="button" className={d.btn} style={{ marginLeft: 'auto' }} onClick={() => setSelected(new Set())}>Seçimi temizle</button>
            </div>
          )}

          {loading ? (
            <div className={`${d.card} ${s.list}`} aria-busy="true" aria-label="Belgeler yükleniyor">
              {Array.from({ length: 6 }).map((_, i) => <div key={i} className={s.skeleton} />)}
            </div>
          ) : loadError ? (
            <div className={`${d.card} ${s.state} ${s.stateError}`} role="alert">
              <div style={{ fontSize: 32 }}>⚠️</div>
              <div className={s.stateTitle}>Belgeler yüklenemedi</div>
              <div>{loadError}</div>
              <button type="button" className={d.btnPrimary} onClick={load}>Tekrar dene</button>
            </div>
          ) : docs.length === 0 ? (
            <div className={`${d.card} ${s.state}`}>
              <div style={{ fontSize: 36 }}>🧠</div>
              <div className={s.stateTitle}>Bilgi bankanız henüz boş</div>
              <div>Yapay zeka asistanın müşterilere doğru bilgi verebilmesi için ilk belgeyi ekleyin.</div>
              <button type="button" className={d.btnPrimary} onClick={() => setModal({ open: true, doc: null })}>+ İlk Belgeyi Ekle</button>
            </div>
          ) : filtered.length === 0 ? (
            <div className={`${d.card} ${s.state}`}>
              <div style={{ fontSize: 32 }}>🔍</div>
              <div className={s.stateTitle}>Filtrelere uygun belge bulunamadı</div>
              {hasFilters && <button type="button" className={d.btn} onClick={clearFilters}>Filtreleri temizle</button>}
            </div>
          ) : (
            <KnowledgeDocList
              docs={pageDocs} total={filtered.length} view={view}
              sortKey={sortKey} sortDir={sortDir} onSort={onSort}
              page={currentPage} pageSize={pageSize} onPage={setPage} onPageSize={n => { setPageSize(n); setPage(1) }}
              selected={selected} onToggleSelect={toggleSelect} onToggleAll={toggleAll}
              togglingId={togglingId} onToggleActive={handleToggle}
              onOpen={setPreview} onEdit={doc => setModal({ open: true, doc })} onDelete={doc => setConfirm({ kind: 'doc', doc })}
            />
          )}
        </div>

        {/* Sağ: kanal asistanları ayarları */}
        <div className={s.stack}>
          <VoiceAiSettings
            onToast={showToast}
            whatsappLockNotice={whatsappLocked ? whatsappNotice : undefined}
            activeDirection={flowDirection}
            onDirectionChange={requestFlowDirectionChange}
          />
        </div>
      </div>

      {/* Konuşma akışı */}
      <div id="whatsapp-akisi" className={`${d.card} ${s.stack}`}>
        <div className={s.spread}>
          <div>
            <h3 className={s.h3}>
              <Workflow size={16} style={{ color: 'var(--pc-blue)', flexShrink: 0 }} />
              Konuşma Akışı Senaryoları
            </h3>
            <p className={s.sub}>Görüşme sorularını, koşulları ve işlemleri görsel olarak tasarlayın</p>
          </div>
          <Segment value={flowDirection} onChange={requestFlowDirectionChange} label="Akış türü" options={flowOptions} />
        </div>
        {whatsappLocked ? (
          <div className={s.lockedFlow}>
            <div className={s.row} aria-label="WhatsApp akış işlemleri">
              {['Adım ekle', 'Akışı dene', 'Kaydet'].map(label => (
                <button key={label} type="button" className={s.lockedAction} disabled>{label}</button>
              ))}
            </div>
            <div className={s.emptyFlow} role="status" aria-live="polite">
              <strong>{whatsappNotice}</strong>
              {whatsappStatus === 'disconnected' && (canManageWhatsApp
                ? <a className={d.btnPrimary} href="?tab=integrations#whatsapp-baglantisi">WhatsApp’ı bağla</a>
                : <span>Bağlantı için işletme yöneticinize başvurun.</span>)}
              {whatsappStatus === 'unavailable' && (
                <button type="button" className={d.btn} onClick={() => window.dispatchEvent(new Event('clinic:whatsapp-status-changed'))}>Tekrar dene</button>
              )}
            </div>
          </div>
        ) : (
          <FlowBuilder key={flowDirection} direction={flowDirection} onDirtyChange={setFlowDirty} />
        )}
      </div>

      {/* Önizleme çekmecesi */}
      {preview && (
        <KnowledgeDocPreview
          doc={preview} toggling={togglingId === preview.id}
          onClose={() => setPreview(null)}
          onEdit={doc => { setPreview(null); setModal({ open: true, doc }) }}
          onDelete={doc => setConfirm({ kind: 'doc', doc })}
          onToggleActive={handleToggle}
        />
      )}

      {modal.open && (
        <DocModal doc={modal.doc} onClose={() => { if (!saving) setModal({ open: false, doc: null }) }} onSave={handleSave} saving={saving} />
      )}

      {callModalOpen && (
        <ModalShell icon="📞" title="Yapay Zeka ile Ara" subtitle="Giden arama akışı ile dış arama başlatın" onClose={() => setCallModalOpen(false)} onSubmit={handleOutboundCall}
          footer={(
            <>
              <button type="button" className={d.btn} onClick={() => setCallModalOpen(false)} disabled={calling}>İptal</button>
              <button type="submit" className={d.btnPrimary} disabled={calling || !isCompleteTrPhone(callPhone)}>{calling ? 'Aranıyor…' : 'Arama başlat'}</button>
            </>
          )}>
          <div className={d.subcard}>
            <div className={s.label}>
              Hedef telefon numarası
              <InfoTooltip title="Arama bilgileri">
                Arama şu ayarlarla başlar: çıkış numarası {outboundCallerId ? `0 (${outboundCallerId.slice(1, 4)}) ${outboundCallerId.slice(4, 7)} ${outboundCallerId.slice(7, 9)} ${outboundCallerId.slice(9, 11)}` : '—'}, akış “giden arama akışı (anket ve takip)”, açılış cümlesi “giden arama karşılama mesajı”. Aranan kişinin asistan arama izni olması gerekir.
              </InfoTooltip>
            </div>
            <PhoneMaskedInput value={callPhone} onValueChange={v => { setCallPhone(v); setCallErrors({}) }} placeholder="0 (5XX) XXX XX XX" className={`${d.input} ${callErrors.phone ? s.inputError : ''}`} />
            <FieldError message={callErrors.phone} />
          </div>
        </ModalShell>
      )}

      {confirmProps && (
        <ConfirmModal isOpen title={confirmProps.title} message={confirmProps.message} variant={confirmProps.variant} confirmText={confirmProps.confirmText}
          onClose={() => setConfirm(null)} onConfirm={() => { const run = confirmProps.run; setConfirm(null); void run() }} />
      )}
    </div>
  )
}
