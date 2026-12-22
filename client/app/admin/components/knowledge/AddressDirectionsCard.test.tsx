/** @vitest-environment happy-dom */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AddressDirectionsCard from './AddressDirectionsCard'

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('AddressDirectionsCard', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  it('şubeler arası Tam Adres Tarifi yükler ve kaydeder', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/admin/settings/address-directions' && (!init || !init.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            canEdit: true,
            units: [
              { branchId: null, name: 'Ana İşletme', directions: 'Kat 2, sağ kapı' },
              { branchId: 'sube-2', name: 'Kadıköy Şubesi', directions: 'Moda Cad. No:10' },
            ],
          }),
        } as Response
      }
      if (url === '/api/admin/settings/address-directions' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body || '{}'))
        return {
          ok: true,
          status: 200,
          json: async () => ({ directions: body.directions.trim() }),
        } as Response
      }
      return { ok: false, status: 404, json: async () => ({}) } as Response
    })
    vi.stubGlobal('fetch', fetchMock)

    const onToast = vi.fn()
    await act(async () => root.render(<AddressDirectionsCard onToast={onToast} />))
    await flush()

    const textarea = container.querySelector('#flow-adres-tarifi') as HTMLTextAreaElement
    expect(textarea).toBeTruthy()
    expect(textarea.value).toBe('Kat 2, sağ kapı')
    expect(container.textContent).toContain('Tüm Asistan Akışları')

    const kadikoyTab = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Kadıköy Şubesi'))
    expect(kadikoyTab).toBeTruthy()
    await act(async () => { kadikoyTab!.click() })
    expect(textarea.value).toBe('Moda Cad. No:10')

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(textarea, 'Moda Cad. No:10 Kat:3')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })

    const saveBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Adresi Kaydet'))
    expect(saveBtn).toBeTruthy()
    expect(saveBtn!.disabled).toBe(false)
    await act(async () => { saveBtn!.click() })
    await flush()

    const putCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(putCall).toBeTruthy()
    expect(JSON.parse(String(putCall![1]!.body))).toEqual({
      branchId: 'sube-2',
      previous: 'Moda Cad. No:10',
      directions: 'Moda Cad. No:10 Kat:3',
    })
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining('kaydedildi'), 'success')
  })

  it('yetkisi olmayan kullanıcıda salt okunur gösterir', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          canEdit: false,
          units: [{ branchId: null, name: 'Ana İşletme', directions: 'Merkez bina' }],
        }),
      }) as Response),
    )

    await act(async () => root.render(<AddressDirectionsCard />))
    await flush()

    const textarea = container.querySelector('#flow-adres-tarifi') as HTMLTextAreaElement
    expect(textarea.disabled).toBe(true)
    expect(textarea.value).toBe('Merkez bina')
    expect(container.textContent).not.toContain('Adresi Kaydet')
  })
})
