'use client'

import { useEffect, useState } from 'react'
import { Bell } from 'lucide-react'
import depth from '@/styles/clinic-depth.module.css'

type AddressState = 'checking' | 'preparing' | 'waiting-device' | 'ready' | 'unavailable' | 'error'
export type BusinessAddressStatus = { state: AddressState; hostname: string | null }

export function useBusinessAddressStatus(clinicId: string | undefined): BusinessAddressStatus {
  const [status, setStatus] = useState<BusinessAddressStatus>({ state: 'checking', hostname: null })
  useEffect(() => {
    if (!clinicId) return
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const check = async () => {
      try {
        const response = await fetch('/api/auth/business-address', { cache: 'no-store', signal: AbortSignal.timeout(15_000) })
        if (!response.ok) throw new Error(`Adres durumu alınamadı (${response.status}).`)
        const data = await response.json() as { hostname?: unknown; ready?: unknown }
        if (typeof data.hostname !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.aksatmaz\.com$/.test(data.hostname)) {
          if (active) setStatus({ state: 'unavailable', hostname: null })
        } else if (data.ready !== true) {
          if (active) setStatus({ state: 'preparing', hostname: data.hostname })
        } else {
          try {
            const checkResponse = await fetch(`https://${data.hostname}/api/public/address`, {
              cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000),
            })
            if (!checkResponse.ok) throw new Error(`Adres doğrulanamadı (${checkResponse.status}).`)
            const address = await checkResponse.json() as { hostname?: unknown; clinicId?: unknown }
            if (active) setStatus({
              state: address.hostname === data.hostname && address.clinicId === clinicId ? 'ready' : 'waiting-device',
              hostname: data.hostname,
            })
          } catch (error) {
            console.warn('[İşletme adresi] Bu cihazda doğrulama bekleniyor:', error)
            if (active) setStatus({ state: 'waiting-device', hostname: data.hostname })
          }
        }
      } catch (error) {
        console.error('[İşletme adresi] Durum alınamadı:', error)
        if (active) setStatus(previous => ({ ...previous, state: 'error' }))
      } finally {
        if (active) timer = setTimeout(check, 20_000)
      }
    }
    setStatus({ state: 'checking', hostname: null })
    void check()
    return () => { active = false; clearTimeout(timer) }
  }, [clinicId])
  return status
}

export function BusinessAddressCard({ status }: { status: BusinessAddressStatus }) {
  const message: Record<AddressState, string> = {
    checking: 'İşletme adresiniz kontrol ediliyor.',
    preparing: 'İşletme adresiniz hazırlanıyor.',
    'waiting-device': 'Adresin bu cihazda açılması bekleniyor.',
    ready: 'İşletme adresiniz hazır.',
    unavailable: 'İşletmenize ait bir web adresi bulunamadı.',
    error: 'Adres durumu alınamadı. Otomatik olarak tekrar denenecek.',
  }
  return (
    <div className={depth.subcard} role="status" style={{ display: 'grid', gap: 8, padding: 14, overflowWrap: 'anywhere' }}>
      <strong>İşletme web adresi</strong>
      {status.hostname && <span>{status.hostname}</span>}
      {status.state === 'ready' && status.hostname ? (
        <a className={depth.btnPrimary} href={`https://${status.hostname}/`} target="_blank" rel="noopener noreferrer">
          <span style={{ color: '#ffffff' }}>Web asistanını aç</span>
        </a>
      ) : <span style={{ color: 'var(--foreground-2)' }}>{message[status.state]}</span>}
      {status.hostname && status.state !== 'ready' && (
        <a className={depth.btn} href={`${process.env.NODE_ENV === 'production' ? 'https://aksatmaz.com' : ''}/isletme/${status.hostname.slice(0, -'.aksatmaz.com'.length)}`}
          target="_blank" rel="noopener noreferrer">
          Geçici asistan adresini aç
        </a>
      )}
    </div>
  )
}

export function BusinessAddressNotification({ status }: { status: BusinessAddressStatus }) {
  const [open, setOpen] = useState(false)
  return (
    <div style={{ position: 'relative' }}>
      <button type="button" className={depth.btn} aria-label="Bildirimler" aria-expanded={open}
        onClick={() => setOpen(value => !value)}>
        <Bell size={18} />
      </button>
      {open && (
        <div style={{
          position: 'absolute', right: 0, top: 'calc(100% + 8px)', width: 'min(320px, calc(100vw - 24px))',
          zIndex: 100, padding: 10, background: 'var(--card-bg)', border: '1.5px solid var(--input-border)',
          borderRadius: 14, boxShadow: 'var(--pc-modal-shadow)',
        }}>
          <BusinessAddressCard status={status} />
        </div>
      )}
    </div>
  )
}
