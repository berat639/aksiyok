// @vitest-environment happy-dom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

import { resetGoogleMapsLoaderForTests } from '@/lib/google-maps-loader'
import GenelBilgilerSection from './GenelBilgilerSection'

let container: HTMLDivElement
let root: Root

const flush = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0))
  })
}

const byText = (text: string) =>
  Array.from(container.querySelectorAll<HTMLElement>('button, h2, h3, span, p, label, div')).find(
    (el) => el.textContent?.trim() === text,
  )

const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy()
  await act(async () => {
    ;(el as HTMLElement).click()
  })
}

const type = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function mockFetch() {
  let profile: unknown = null
  return vi.fn(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/admin/settings/business-profile')) {
      if (init?.method === 'PUT') {
        const payload = JSON.parse(String(init.body))
        if (!payload.onlyIfMissing || !profile) profile = payload.profile
      }
      return { ok: true, json: async () => ({ profile }) } as Response
    }
    const body = url.startsWith('/api/calendar/working-hours')
      ? { startTime: '09:00', endTime: '19:00', workingDays: [0, 1, 2, 3, 4, 5] }
      : url.startsWith('/api/admin/settings/working-hours')
        ? { workingHours: { startTime: '09:00', endTime: '19:00', workingDays: [0, 1, 2, 3, 4, 5] } }
        : {}
    return { ok: true, json: async () => body } as Response
  })
}

beforeEach(() => {
  window.localStorage.clear()
  resetGoogleMapsLoaderForTests()
  vi.stubGlobal('fetch', mockFetch())
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

describe('GenelBilgilerSection', () => {
  it('hero şeridi, bölüm kartları ve temel alanları render eder', async () => {
    await act(async () => root.render(<GenelBilgilerSection scope="c1" />))
    await flush()

    expect(container.textContent).toContain('Ana İşletme')
    expect(container.textContent).toContain('İşletme Ekle')
    expect(container.textContent).toContain('Bugün:')
    expect(container.textContent).toContain('İşletme adı')
    expect(container.textContent).not.toContain('İşletme kategorisi')
    expect(container.textContent).toContain('Çalışma saatleri')
    expect(container.textContent).not.toContain('Tam Adres Tarifi')
    expect(container.textContent).toContain('Konum ve Google Harita')
    expect(container.textContent).toContain('İşletme konumu')
    expect(container.textContent).toContain('Cmt')
    expect(container.querySelector('#isletme-adi')).toBeTruthy()
    expect(container.querySelector('#isletme-adres-tarifi')).toBeNull()
    expect(container.querySelector('#isletme-konum-ara')).toBeTruthy()
  })

  it('eksik alanlarla kaydetmeye izin vermez ve kategori istemez', async () => {
    await act(async () => root.render(<GenelBilgilerSection scope="c1" />))
    await flush()

    await click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Kaydet'))
    expect(container.textContent).toContain('İşletme adı gerekli.')
    expect(container.textContent).not.toContain('kategori')
    expect(container.textContent).toContain('İşletme konumunu belirleyin.')
  })

  it('gizlenen kategori bilgilerini profil kaydedilirken korur', async () => {
    const key = 'axamaz.business-profile.v1:c1'
    window.localStorage.setItem(key, JSON.stringify({
      name: 'İşletme', primaryCategory: 'Emlak Ofisi', extraCategories: ['Danışmanlık'],
      location: { lat: 39.91, lng: 32.86, address: 'Ankara' }, addressDirections: '',
      hours: Array.from({ length: 7 }, () => ({ open: true, ranges: [{ start: '09:00', end: '18:00' }] })),
    }))
    await act(async () => root.render(<GenelBilgilerSection scope="c1" />))
    await flush()
    expect(container.textContent).not.toContain('Emlak Ofisi')
    await type(container.querySelector<HTMLInputElement>('#isletme-adi')!, 'Yeni ad')
    await click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Kaydet'))
    expect(JSON.parse(window.localStorage.getItem(key)!)).toMatchObject({
      name: 'Yeni ad', primaryCategory: 'Emlak Ofisi', extraCategories: ['Danışmanlık'],
    })
  })

  it('yerel profili yalnızca sunucuda kayıt yoksa aktarır', async () => {
    const key = 'axamaz.business-profile.v1:c1'
    const local = {
      name: 'Yerel işletme', primaryCategory: '', extraCategories: [],
      location: { lat: 39.91, lng: 32.86, address: 'Ankara' }, addressDirections: '',
      hours: Array.from({ length: 7 }, () => ({ open: true, ranges: [{ start: '09:00', end: '18:00' }] })),
    }
    window.localStorage.setItem(key, JSON.stringify(local))
    await act(async () => root.render(<GenelBilgilerSection scope="c1" />))
    await flush()
    const calls = vi.mocked(fetch).mock.calls
    const migration = calls.find(([url, init]) => url === '/api/admin/settings/business-profile' && init?.method === 'PUT')
    expect(JSON.parse(String(migration?.[1]?.body))).toMatchObject({ onlyIfMissing: true, profile: local })
  })

  it('sunucu kaydını eski yerel kaydın üzerine yazmadan gösterir', async () => {
    const local = {
      name: 'Yerel işletme', primaryCategory: '', extraCategories: [],
      location: { lat: 39.91, lng: 32.86, address: 'Ankara' }, addressDirections: '',
      hours: Array.from({ length: 7 }, () => ({ open: true, ranges: [{ start: '09:00', end: '18:00' }] })),
    }
    window.localStorage.setItem('axamaz.business-profile.v1:c1', JSON.stringify(local))
    const originalFetch = mockFetch()
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
      url === '/api/admin/settings/business-profile'
        ? { ok: true, json: async () => ({ profile: { ...local, name: 'Sunucu işletmesi' } }) } as Response
        : originalFetch(url, init)))
    await act(async () => root.render(<GenelBilgilerSection scope="c1" />))
    await flush()
    expect(container.querySelector<HTMLInputElement>('#isletme-adi')?.value).toBe('Sunucu işletmesi')
    expect(JSON.parse(window.localStorage.getItem('axamaz.business-profile.v1:c1')!).name).toBe('Yerel işletme')
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => url === '/api/admin/settings/business-profile' && init?.method === 'PUT')).toBe(false)
  })

  it('sunucu kaydı başarısız olduğunda başarı göstermeden hatayı bildirir', async () => {
    const local = {
      name: 'İşletme', primaryCategory: '', extraCategories: [],
      location: { lat: 39.91, lng: 32.86, address: 'Ankara' }, addressDirections: '',
      hours: Array.from({ length: 7 }, () => ({ open: true, ranges: [{ start: '09:00', end: '18:00' }] })),
    }
    window.localStorage.setItem('axamaz.business-profile.v1:c1', JSON.stringify(local))
    const originalFetch = mockFetch()
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/admin/settings/business-profile') {
        return init?.method === 'PUT'
          ? { ok: false, json: async () => ({ error: 'Kaydetme yetkiniz yok.' }) } as Response
          : { ok: true, json: async () => ({ profile: local }) } as Response
      }
      return originalFetch(url, init)
    }))
    await act(async () => root.render(<GenelBilgilerSection scope="c1" />))
    await flush()
    await type(container.querySelector<HTMLInputElement>('#isletme-adi')!, 'Yeni ad')
    await click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Kaydet'))
    await flush()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Kaydetme yetkiniz yok.')
    expect(container.textContent).not.toContain('Genel işletme bilgileri kaydedildi.')
    expect(JSON.parse(window.localStorage.getItem('axamaz.business-profile.v1:c1')!).name).toBe('İşletme')
  })

  it('sunucudaki kayıt okunamadığında yerel verinin üzerine yazılmasına izin vermez', async () => {
    const originalFetch = mockFetch()
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) =>
      url === '/api/admin/settings/business-profile'
        ? { ok: false, json: async () => ({ error: 'Bilgiler okunamadı.' }) } as Response
        : originalFetch(url, init)))
    await act(async () => root.render(<GenelBilgilerSection scope="c1" />))
    await flush()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Sayfayı yenileyip tekrar deneyin.')
    expect(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Kaydet')?.disabled).toBe(true)
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => url === '/api/admin/settings/business-profile' && init?.method === 'PUT')).toBe(false)
  })

  it('çalışma saatleri takvim ayarından başlar, gün açıp kapatır ve özel saatleri açar', async () => {
    await act(async () => root.render(<GenelBilgilerSection scope="c1" />))
    await flush()

    const sat = container.querySelector<HTMLButtonElement>('[aria-label="Cumartesi açık"]')
    expect(sat).toBeTruthy()
    expect(container.textContent).toContain('09:00')
    await click(container.querySelector('[aria-label="Pazar kapalı"]'))
    expect(container.querySelector('[aria-label="Pazar açık"]')).toBeTruthy()
    await click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Günlere özel saat belirle')))
    expect(container.textContent).toContain('Pazartesi')
  })

  it('konum araması adresi ve Google Harita embed iframe URL sini günceller', async () => {
    await act(async () => root.render(<GenelBilgilerSection scope="c1" />))
    await flush()

    const iframe = container.querySelector<HTMLIFrameElement>('iframe[title="İşletme konumu Google Harita"]')
    expect(iframe?.src).toContain('maps.google.com/maps')
    expect(iframe?.src).not.toContain('openstreetmap')

    await type(container.querySelector<HTMLInputElement>('#isletme-konum-ara')!, 'Çankaya')
    await act(async () => {
      await new Promise((r) => setTimeout(r, 360))
    })
    await click(Array.from(container.querySelectorAll('[role="option"]')).find((o) => o.textContent?.includes('Çankaya')))
    expect(container.textContent).toContain('Çankaya, Ankara')
    expect(container.querySelector<HTMLIFrameElement>('iframe')?.src).toContain('39.9179,32.8627')
  })

  it('çoklu işletme ekleme/seçme/kaldırma ve dolu profil kaydını tamamlar', async () => {
    const onSaved = vi.fn()
    await act(async () => root.render(<GenelBilgilerSection scope="c1" onSaved={onSaved} />))
    await flush()

    await type(container.querySelector<HTMLInputElement>('#isletme-adi')!, 'Örnek İşletme Merkez')
    await type(container.querySelector<HTMLInputElement>('#isletme-konum-ara')!, 'Çankaya')
    await act(async () => {
      await new Promise((r) => setTimeout(r, 360))
    })
    await click(Array.from(container.querySelectorAll('[role="option"]')).find((o) => o.textContent?.includes('Çankaya')))

    await click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'İşletme Ekle'))
    expect(container.textContent).toContain('+1 şube')
    expect(container.textContent).toContain('İşletme 2')
    expect(container.textContent).not.toContain('Ortak kategori:')

    await type(container.querySelector<HTMLInputElement>('#isletme-adi')!, 'Örnek İşletme Şube')
    expect(container.textContent).toContain('Örnek İşletme Şube')

    await click(container.querySelector('[aria-label="Bu işletmeyi kaldır"]'))
    expect(container.textContent).not.toContain('+1 şube')
    expect(container.textContent).toContain('Örnek İşletme Merkez')

    await click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Kaydet'))
    await flush()

    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('Genel işletme bilgileri kaydedildi.')
    expect(container.textContent).toContain('Takvim saat aralığı')
  })
})
