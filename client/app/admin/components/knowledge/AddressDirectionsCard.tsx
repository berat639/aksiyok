'use client'

import { useCallback, useEffect, useState } from 'react'
import { Navigation, RefreshCw, Save } from 'lucide-react'
import InfoTooltip from '../ui/InfoTooltip'
import d from '../../../../styles/clinic-depth.module.css'
import s from './KnowledgeTab.module.css'

export interface AddressDirectionUnit {
  branchId: string | null
  name: string
  directions: string
}

const MAX_DIRECTIONS_LEN = 600

interface AddressDirectionsCardProps {
  onToast?: (msg: string, type?: 'success' | 'error') => void
  compact?: boolean
}

export default function AddressDirectionsCard({ onToast, compact = false }: AddressDirectionsCardProps) {
  const [units, setUnits] = useState<AddressDirectionUnit[]>([])
  const [savedMap, setSavedMap] = useState<Record<string, string>>({})
  const [draftMap, setDraftMap] = useState<Record<string, string>>({})
  const [selectedKey, setSelectedKey] = useState<string>('primary')
  const [canEdit, setCanEdit] = useState(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const keyFor = (branchId: string | null) => branchId ?? 'primary'

  const loadDirections = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/admin/settings/address-directions', { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(typeof data?.error === 'string' ? data.error : 'Tam adres tarifi yüklenemedi.')
        return
      }
      const list: AddressDirectionUnit[] = Array.isArray(data?.units) && data.units.length > 0
        ? data.units.map((u: any) => ({
            branchId: typeof u?.branchId === 'string' ? u.branchId : null,
            name: typeof u?.name === 'string' && u.name.trim() ? u.name.trim() : 'Ana işletme',
            directions: typeof u?.directions === 'string' ? u.directions : '',
          }))
        : [{ branchId: null, name: 'Ana işletme', directions: '' }]
      const nextSaved: Record<string, string> = {}
      for (const u of list) nextSaved[keyFor(u.branchId)] = u.directions
      setUnits(list)
      setSavedMap(nextSaved)
      setDraftMap(nextSaved)
      setCanEdit(Boolean(data?.canEdit))
      setSelectedKey(prev => (list.some(u => keyFor(u.branchId) === prev) ? prev : keyFor(list[0]!.branchId)))
    } catch {
      setError('Tam adres tarifi sunucudan alınamadı.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadDirections()
  }, [loadDirections])

  const activeUnit = units.find(u => keyFor(u.branchId) === selectedKey) || units[0] || {
    branchId: null,
    name: 'Ana işletme',
    directions: '',
  }
  const activeKey = keyFor(activeUnit.branchId)
  const draftValue = draftMap[activeKey] ?? ''
  const savedValue = savedMap[activeKey] ?? ''
  const isDirty = draftValue.trim() !== savedValue.trim()

  const handleSave = async () => {
    if (!canEdit || saving) return
    setSaving(true)
    setError('')
    try {
      const res = await fetch('/api/admin/settings/address-directions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branchId: activeUnit.branchId,
          previous: savedValue,
          directions: draftValue,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const msg = typeof data?.error === 'string' ? data.error : 'Tam adres tarifi kaydedilemedi.'
        setError(msg)
        if (res.status === 409 || res.status === 404) {
          await loadDirections()
        }
        onToast?.(msg, 'error')
        return
      }
      const stored = typeof data?.directions === 'string' ? data.directions : draftValue.trim()
      setSavedMap(prev => ({ ...prev, [activeKey]: stored }))
      setDraftMap(prev => ({ ...prev, [activeKey]: stored }))
      onToast?.('✅ Tam adres tarifi tüm asistan akışları için kaydedildi', 'success')
    } catch {
      const msg = 'Sunucuya bağlanılamadı. Tekrar deneyin.'
      setError(msg)
      onToast?.(msg, 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={d.subcard} style={{ display: 'flex', flexDirection: 'column', gap: compact ? 8 : 10, ...(compact ? { padding: 12 } : {}) }}>
      <div className={s.spread} style={compact ? { flexWrap: 'wrap', gap: 8 } : undefined}>
        <div className={s.row} style={{ gap: 8 }}>
          <span
            aria-hidden="true"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: compact ? 24 : 28,
              height: compact ? 24 : 28,
              borderRadius: 8,
              background: 'linear-gradient(180deg, #2563eb 0%, #1d4ed8 100%)',
              border: '1px solid #1d4ed8',
              boxShadow: 'var(--pc-clay-primary)',
              color: '#ffffff',
              flexShrink: 0,
            }}
          >
            <Navigation size={compact ? 12 : 14} strokeWidth={2.3} color="#ffffff" />
          </span>
          <label htmlFor="flow-adres-tarifi" style={{ fontSize: compact ? 12 : 13.5, fontWeight: 800, color: 'var(--foreground)', cursor: 'pointer' }}>
            Tam Adres Tarifi
          </label>
          {!compact && <span className={d.badge}>Tüm Asistan Akışları</span>}
          <InfoTooltip title="Tam Adres Tarifi">
            Bina, kat, daire ve giriş tarifini yazın. Gelen arama, giden arama, web ve WhatsApp asistanlarının tümü adres veya yol tarifi sorulduğunda bu metni doğrudan paylaşır; akışta konum gönderme adımı ekli olmasa bile asistan bu tarifi kullanır.
          </InfoTooltip>
        </div>

        <div className={s.row}>
          <span className={`${s.counter} ${draftValue.length >= MAX_DIRECTIONS_LEN ? s.counterWarn : ''}`}>
            {draftValue.length}/{MAX_DIRECTIONS_LEN}
          </span>
          {canEdit && (
            <button
              type="button"
              className={d.btnPrimary}
              disabled={loading || saving || !isDirty}
              onClick={() => void handleSave()}
              style={{ minHeight: compact ? 28 : 32, padding: compact ? '4px 10px' : '5px 12px', fontSize: compact ? 11 : 12 }}
            >
              <Save size={compact ? 12 : 13} color="#ffffff" />
              <span style={{ color: '#ffffff' }}>{saving ? 'Kaydediliyor…' : 'Adresi Kaydet'}</span>
            </button>
          )}
        </div>
      </div>

      {units.length > 1 && (
        <div className={d.segmentTrack} role="tablist" aria-label="Şube adres tarifi seçimi" style={{ alignSelf: 'flex-start' }}>
          {units.map(unit => {
            const k = keyFor(unit.branchId)
            const active = k === activeKey
            return (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={active}
                className={active ? d.segmentActive : d.segment}
                onClick={() => setSelectedKey(k)}
              >
                <span style={{ color: active ? '#ffffff' : undefined }}>{unit.name}</span>
              </button>
            )
          })}
        </div>
      )}

      {loading ? (
        <div className={s.muted} style={{ fontSize: 12 }}>Tam adres tarifi yükleniyor…</div>
      ) : (
        <textarea
          id="flow-adres-tarifi"
          aria-label="Tam Adres Tarifi"
          className={`${d.input} ${s.textarea} ${error ? s.inputError : ''}`}
          rows={2}
          maxLength={MAX_DIRECTIONS_LEN}
          disabled={!canEdit || saving}
          value={draftValue}
          onChange={e => {
            setDraftMap(prev => ({ ...prev, [activeKey]: e.target.value }))
            if (error) setError('')
          }}
          placeholder="Örn: Yıldızevler Mah. 712. Sk. No:5 Kat:4 Daire:8, Çankaya/Ankara. Eczanenin yanındaki girişten asansörle 4. kat."
        />
      )}

      {!loading && !canEdit && (
        <div className={s.hint}>Adres tarifini yalnızca işletme ayar yetkisine sahip kullanıcılar güncelleyebilir.</div>
      )}

      {error && (
        <div className={s.row} style={{ justifyContent: 'space-between' }}>
          <span className={s.error} role="alert" style={{ marginTop: 0 }}>{error}</span>
          <button type="button" className={d.btn} onClick={() => void loadDirections()} style={{ minHeight: 28, padding: '3px 10px', fontSize: 11.5 }}>
            <RefreshCw size={12} />
            <span>Yenile</span>
          </button>
        </div>
      )}
    </div>
  )
}
