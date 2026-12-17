import { describe, expect, test } from 'bun:test'
import { withGeneratedStockCode } from './stock-code'

describe('otomatik stok kodu', () => {
  const columns = [{ id: 'code', fieldType: 'text', config: { autoStockCode: true } }]

  test('boş kodlar için farklı kodlar üretir', () => {
    const first = withGeneratedStockCode(columns, { name: 'Kalem' })
    const second = withGeneratedStockCode(columns, { code: '' })
    expect(first.code).toMatch(/^STK-[0-9A-F-]{36}$/)
    expect(second.code).not.toBe(first.code)
    expect(first.name).toBe('Kalem')
  })

  test('girilen kodu ve stok kodu tanımlanmamış tabloları değiştirmez', () => {
    expect(withGeneratedStockCode(columns, { code: 'OZEL-1' }).code).toBe('OZEL-1')
    expect(withGeneratedStockCode([], { name: 'Kalem' })).toEqual({ name: 'Kalem' })
  })
})
