import { describe, expect, test } from 'bun:test'
import { BUSINESS_PROFILE_FLOW_RULE, formatBusinessProfile, isBusinessProfile, type BusinessProfile } from './business-profile'

const hours = Array.from({ length: 7 }, (_, index) => ({
  open: index < 5,
  ranges: [{ start: '09:00', end: '12:00' }, { start: '13:00', end: '18:00' }],
}))
const profile: BusinessProfile = {
  name: 'Merkez',
  primaryCategory: '',
  extraCategories: [],
  location: { lat: 39.9, lng: 32.8, address: 'Merkez adresi' },
  addressDirections: 'İkinci kat',
  hours,
  extraBusinesses: [{
    id: 'sube',
    name: 'Şube',
    location: { lat: 40, lng: 33, address: 'Şube adresi' },
    addressDirections: '',
    hours: hours.map((day, index) => index === 0 ? { open: true, ranges: [{ start: '10:00', end: '16:00' }] } : day),
  }],
}

describe('genel işletme bilgileri', () => {
  test('merkez ve şube için ayrı adres, çoklu saat aralığı ve kapalı günleri sunar', () => {
    const text = formatBusinessProfile(profile)
    expect(text).toContain('Ana işletme: Merkez\nAdres: Merkez adresi')
    expect(text).toContain('Adres tarifi: İkinci kat')
    expect(text).toContain('Pazartesi: 09:00–12:00, 13:00–18:00')
    expect(text).toContain('Pazar: Kapalı')
    expect(text).toContain('Şube: Şube\nAdres: Şube adresi')
    expect(text).toContain('Pazartesi: 10:00–16:00')
    expect(text).toContain('https://maps.google.com/?q=39.9,32.8')
    expect(formatBusinessProfile(profile, false)).not.toContain('maps.google.com')
  })

  test('eksik veya geçersiz işletme, konum ve saatleri reddeder', () => {
    expect(isBusinessProfile(profile)).toBe(true)
    expect(isBusinessProfile({ ...profile, location: { ...profile.location!, lat: 100 } })).toBe(false)
    expect(isBusinessProfile({ ...profile, hours: [{ open: true, ranges: [] }] })).toBe(false)
    expect(isBusinessProfile({ ...profile, hours: [{ open: true, ranges: [{ start: '09:00', end: '14:00' }, { start: '13:00', end: '18:00' }] }, ...hours.slice(1)] })).toBe(false)
    expect(isBusinessProfile({ ...profile, extraBusinesses: [{ ...profile.extraBusinesses![0], name: '' }] })).toBe(false)
  })

  test('adres ve yol tarifi sorulduğunda kayıtlı tarifi kullanır ve yalnızca bilgi soranı randevuya yönlendirmez', () => {
    expect(BUSINESS_PROFILE_FLOW_RULE).toContain('Tam Adres Tarifi')
    expect(BUSINESS_PROFILE_FLOW_RULE).toContain('Yalnızca bilgi isteyen kişiye yanıt verdikten sonra bekle')
    expect(BUSINESS_PROFILE_FLOW_RULE).toContain('ancak müşteri randevu talebinde bulunduğunda başla')
  })
})
