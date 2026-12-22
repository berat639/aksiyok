export function isSmsOtpConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(
    (env.NETGSM_API_USERCODE || '').trim() &&
      (env.NETGSM_API_PASSWORD || '').trim() &&
      (env.NETGSM_API_MSGHEADER || '').trim(),
  )
}

export function isEnvSmtpConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(
    (env.SMTP_HOST || '').trim() &&
      (env.SMTP_USER || '').trim() &&
      (env.SMTP_PASS || '').trim(),
  )
}

export interface ParsedPublicLeadInput {
  companyName: string
  contactName: string
  contactEmail: string
  contactPhone: string | null
  notes: string | null
  requestType: 'pro_upgrade' | 'kurumsal_lead'
  requestedPlan: 'pro' | 'kurumsal'
}

export function parsePublicLeadPayload(
  rawBody: unknown,
): { ok: true; data: ParsedPublicLeadInput } | { ok: false; error: string } {
  const b = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Record<string, unknown>
  const companyName = String(b.companyName ?? b.company ?? '').trim().slice(0, 160)
  const contactName = String(b.contactName ?? b.name ?? '').trim().slice(0, 120)
  const contactEmail = String(b.contactEmail ?? b.email ?? '').trim().toLowerCase().slice(0, 160)
  const rawPhone = b.contactPhone ?? b.phone
  const trimmedPhone = rawPhone !== undefined && rawPhone !== null ? String(rawPhone).trim().slice(0, 40) : ''
  const contactPhone = trimmedPhone || null
  const rawNotes = b.notes ?? b.note ?? b.message
  const trimmedNotes = rawNotes !== undefined && rawNotes !== null ? String(rawNotes).trim().slice(0, 2000) : ''
  const notes = trimmedNotes || null
  const requestType = b.requestType === 'pro_upgrade' ? 'pro_upgrade' : 'kurumsal_lead'
  const requestedPlan = requestType === 'pro_upgrade' ? 'pro' : 'kurumsal'

  if (companyName.length < 2) {
    return { ok: false, error: 'Firma / kurum adı en az 2 karakter olmalıdır.' }
  }
  if (contactName.length < 2) {
    return { ok: false, error: 'Yetkili ad soyad en az 2 karakter olmalıdır.' }
  }
  if (!contactEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    return { ok: false, error: 'Geçerli bir kurumsal e-posta adresi girin.' }
  }

  return {
    ok: true,
    data: {
      companyName,
      contactName,
      contactEmail,
      contactPhone,
      notes,
      requestType,
      requestedPlan,
    },
  }
}
