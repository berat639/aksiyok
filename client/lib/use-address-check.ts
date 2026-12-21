'use client'

import { useEffect, useState } from 'react'
import { addressError } from './business-address'

export function useAddressCheck(label: string) {
  const [result, setResult] = useState<{ label: string; available: boolean; message: string }>()
  const error = addressError(label)
  useEffect(() => {
    setResult(undefined)
    if (error) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/public/signup/address?address=${encodeURIComponent(label)}`, {
          cache: 'no-store', signal: controller.signal,
        })
        if (!response.ok) throw new Error('Adres kontrol edilemedi.')
        const data = await response.json()
        if (!controller.signal.aborted) setResult({
          label, available: data.available === true,
          message: data.available === true ? 'Bu adres kullanılabilir.' : data.error || 'Farklı bir adres seçin.',
        })
      } catch {
        if (!controller.signal.aborted) setResult({ label, available: false, message: 'Adres kontrol edilemedi. Lütfen tekrar deneyin.' })
      }
    }, 350)
    return () => { clearTimeout(timer); controller.abort() }
  }, [label, error])
  if (result?.label === label) return result
  return { available: false, message: label ? error || 'Adres kontrol ediliyor…' : '' }
}
