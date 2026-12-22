'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import styles from './EvolutionWhatsAppCard.module.css'

type Connection = {
  clinicId: string
  connected: boolean
  linkedPhone: string | null
  connectionState: string
  enabled: boolean
  aiEnabled: boolean
}
type Pairing = { clinic: Connection; qrcode: string | null }

async function request<T>(clinicId: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api/admin/whatsapp/${encodeURIComponent(clinicId)}/${path}`, {
    method,
    cache: 'no-store',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    if (response.status === 401) throw new Error('Oturumunuz sona erdi. Lütfen yeniden giriş yapın.')
    if (response.status === 403) throw new Error('WhatsApp bağlantısını işletme yöneticisi düzenleyebilir.')
    throw new Error('WhatsApp bağlantısına şu anda erişilemiyor. Lütfen yeniden deneyin.')
  }
  return response.json()
}

export default function EvolutionWhatsAppCard({ clinicId }: { clinicId: string }) {
  const [config, setConfig] = useState<Connection | null>(null)
  const [qr, setQr] = useState<string | null>(null)
  const [pairing, setPairing] = useState(false)
  const [busy, setBusy] = useState(false)
  const [statusError, setStatusError] = useState('')
  const [actionError, setActionError] = useState('')
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [retry, setRetry] = useState(0)
  const autoPair = useRef(false)
  const actionPending = useRef(false)
  const generation = useRef(0)
  const section = useRef<HTMLElement>(null)

  const applyConfig = useCallback((updated: Connection) => {
    if (updated.clinicId !== clinicId) return
    setConfig(updated)
    setStatusError('')
    if (updated.connected) {
      setQr(null)
      setPairing(false)
    } else {
      setConfirmDisconnect(false)
    }
  }, [clinicId])

  const act = useCallback(async (operation: () => Promise<void>) => {
    if (actionPending.current) return
    actionPending.current = true
    generation.current++
    setBusy(true)
    setActionError('')
    try {
      await operation()
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : 'WhatsApp işlemi tamamlanamadı.')
    } finally {
      actionPending.current = false
      setBusy(false)
    }
  }, [])

  const connect = useCallback(() => act(async () => {
    setQr(null)
    setPairing(true)
    const result = await request<Pairing>(clinicId, 'connect', 'POST')
    if (result.clinic.clinicId !== clinicId) return
    applyConfig(result.clinic)
    setQr(result.clinic.connected ? null : result.qrcode)
  }), [act, applyConfig, clinicId])

  useEffect(() => {
    if (window.location.hash === '#whatsapp-baglantisi') {
      autoPair.current = true
      section.current?.scrollIntoView({ block: 'start' })
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    let querying = false
    const refresh = async () => {
      if (document.hidden || querying || actionPending.current) return
      querying = true
      const version = generation.current
      try {
        const next = await request<Connection>(clinicId, 'status')
        if (cancelled || version !== generation.current) return
        applyConfig(next)
        if (autoPair.current) {
          autoPair.current = false
          if (window.location.hash === '#whatsapp-baglantisi') {
            const url = new URL(window.location.href)
            url.hash = ''
            window.history.replaceState(window.history.state, '', url)
          }
          if (!next.connected) void connect()
        }
      } catch (cause) {
        if (!cancelled && version === generation.current) {
          setStatusError(cause instanceof Error ? cause.message : 'Bağlantı durumu kontrol edilemedi.')
        }
      } finally {
        querying = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, pairing ? 3500 : 20000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [applyConfig, clinicId, connect, pairing, retry])

  // Eski karekodu ekranda bırakmadan aynı işletme oturumu için yenileme sun.
  useEffect(() => {
    if (!qr) return
    const timer = window.setTimeout(() => setQr(null), 40000)
    return () => window.clearTimeout(timer)
  }, [qr])

  const connected = !statusError && config?.connected === true
  const status = statusError ? 'Durum kontrol edilemedi' : !config ? 'Kontrol ediliyor…'
    : connected ? 'WhatsApp bağlı' : pairing ? 'Bağlantı bekleniyor' : 'WhatsApp bağlı değil'

  function updatePreferences(enabled: boolean, aiEnabled: boolean) {
    void act(async () => {
      applyConfig(await request<Connection>(clinicId, 'preferences', 'PATCH', { enabled, aiEnabled }))
    })
  }

  function disconnect() {
    void act(async () => {
      applyConfig(await request<Connection>(clinicId, 'disconnect', 'DELETE'))
      setQr(null)
      setPairing(false)
    })
  }

  return (
    <section ref={section} id="whatsapp-baglantisi" className={styles.card} aria-labelledby="whatsapp-baslik">
      <div className={styles.heading}>
        <h3 id="whatsapp-baslik">WhatsApp bağlantısı</h3>
        <span role="status" className={`${styles.badge} ${connected ? styles.connected : ''}`}>{status}</span>
      </div>
      {(actionError || statusError) && <p className={styles.error} role="alert">{actionError || statusError}</p>}
      {statusError ? (
        <div className={styles.actions}><button type="button" onClick={() => setRetry(value => value + 1)}>Yeniden dene</button></div>
      ) : connected && config ? (
        <>
          <p>Bağlı hat <strong>{config.linkedPhone}</strong></p>
          <div className={styles.preferences} aria-label="WhatsApp tercihleri">
            <label><input type="checkbox" disabled={busy} checked={config.enabled}
              onChange={e => updatePreferences(e.target.checked, e.target.checked && config.aiEnabled)} />
              <strong>WhatsApp gönderimleri</strong></label>
            <label><input type="checkbox" disabled={busy} checked={config.aiEnabled}
              onChange={e => updatePreferences(config.enabled || e.target.checked, e.target.checked)} />
              <strong>Asistanın otomatik yanıtları</strong></label>
          </div>
          <div className={styles.actions}>
            <a className={styles.flowLink} href="?tab=knowledge#whatsapp-akisi">WhatsApp asistan akışını aç</a>
            {!confirmDisconnect && <button type="button" className={styles.secondary} disabled={busy}
              onClick={() => setConfirmDisconnect(true)}>Bağlantıyı kes</button>}
          </div>
          {confirmDisconnect && <div className={styles.confirm} role="group" aria-label="Bağlantıyı kesme onayı">
            <strong>WhatsApp bağlantısı kesilsin mi?</strong>
            <p>Bu işletmenin WhatsApp gönderimleri ve otomatik yanıtları durur.</p>
            <div className={styles.actions}>
              <button type="button" className={styles.danger} disabled={busy} onClick={disconnect}>Bağlantıyı kes</button>
              <button type="button" className={styles.secondary} disabled={busy} onClick={() => setConfirmDisconnect(false)}>Vazgeç</button>
            </div>
          </div>}
        </>
      ) : config && (
        <>
          {qr && <div className={styles.qr}>
            <img src={qr} width={240} height={240} alt="İşletmenin WhatsApp bağlantı karekodu" />
            <p>Telefonunuzda WhatsApp’ı açın. Bağlı cihazlar bölümünden “Cihaz bağla”yı seçip karekodu okutun.</p>
          </div>}
          <div className={styles.actions}><button type="button" disabled={busy} onClick={() => void connect()}>
            {busy ? 'Karekod hazırlanıyor…' : pairing ? 'Karekodu yenile' : 'WhatsApp’ı bağla'}
          </button></div>
        </>
      )}
    </section>
  )
}
