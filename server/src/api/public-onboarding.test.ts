import { describe, expect, test } from 'bun:test'
import { isEnvSmtpConfigured, isSmsOtpConfigured, parsePublicLeadPayload } from './public-onboarding-helpers'

describe('parsePublicLeadPayload', () => {
  test('accepts canonical contactName/contactEmail/contactPhone/notes fields', () => {
    const parsed = parsePublicLeadPayload({
      companyName: 'Anadolu Sağlık Grubu',
      contactName: 'Ayşe Kaya',
      contactEmail: 'AYSE@ANADOLU.COM',
      contactPhone: '+905321234567',
      notes: '4 şube, 25 personel',
      requestType: 'kurumsal_lead',
    })

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.data).toEqual({
      companyName: 'Anadolu Sağlık Grubu',
      contactName: 'Ayşe Kaya',
      contactEmail: 'ayse@anadolu.com',
      contactPhone: '+905321234567',
      notes: '4 şube, 25 personel',
      requestType: 'kurumsal_lead',
      requestedPlan: 'kurumsal',
    })
  })

  test('accepts legacy marketing company/name/email/phone/note/message fields', () => {
    const parsed = parsePublicLeadPayload({
      plan: 'kurumsal',
      company: 'Yıldız Holding',
      name: 'Mehmet Demir',
      phone: '0532 111 22 33',
      email: 'mehmet@yildiz.com.tr',
      note: 'Özel santral kurulumu',
      source: 'aksatmaz-pricing',
    })

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.data).toEqual({
      companyName: 'Yıldız Holding',
      contactName: 'Mehmet Demir',
      contactEmail: 'mehmet@yildiz.com.tr',
      contactPhone: '0532 111 22 33',
      notes: 'Özel santral kurulumu',
      requestType: 'kurumsal_lead',
      requestedPlan: 'kurumsal',
    })
  })

  test('falls back to message when notes and note are absent', () => {
    const parsed = parsePublicLeadPayload({
      companyName: 'Kaya Polikliniği',
      name: 'Selin Aksoy',
      email: 'selin@kaya.com',
      message: 'Çoklu şube teklifi',
    })

    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.data.notes).toBe('Çoklu şube teklifi')
    expect(parsed.data.contactPhone).toBeNull()
  })

  test('rejects missing company, contact name, or invalid email', () => {
    expect(parsePublicLeadPayload({ contactName: 'Ali Veli', contactEmail: 'ali@test.com' }).ok).toBe(false)
    expect(parsePublicLeadPayload({ companyName: 'Test A.Ş.', contactEmail: 'ali@test.com' }).ok).toBe(false)
    expect(parsePublicLeadPayload({ companyName: 'Test A.Ş.', contactName: 'Ali Veli', contactEmail: 'gecersiz' }).ok).toBe(false)
  })

  test('detects SMS and env SMTP OTP channel availability from env vars', () => {
    expect(isSmsOtpConfigured({})).toBe(false)
    expect(
      isSmsOtpConfigured({
        NETGSM_API_USERCODE: 'u',
        NETGSM_API_PASSWORD: 'p',
        NETGSM_API_MSGHEADER: 'AKSATMAZ',
      }),
    ).toBe(true)
    expect(isEnvSmtpConfigured({})).toBe(false)
    expect(isEnvSmtpConfigured({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u', SMTP_PASS: 'p' })).toBe(true)
  })
})
