import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import { db } from '../db/client'
import { authOtpChallenges, clinicMemberships, clinics, users } from '../db/schema'
import { createSession } from '../db/repositories/users'
import { signToken } from '../middleware/auth'
import { findTenantByHostname, hostnameFromRequest, isSharedAppHostname } from './context'

function digest(code: string, proof: string) {
  return createHash('sha256').update(`${code}:${proof}`).digest('hex')
}

export function newPanelTransfer(
  target: string, userId: string, clinicId: string, plan: string,
  binding: { channel: 'signup' | 'google'; proof: string },
) {
  const code = randomBytes(32).toString('base64url')
  return {
    code,
    row: {
      target, channel: binding.channel, purpose: 'panel_transfer',
      codeHash: digest(code, binding.proof),
      payload: { userId, clinicId, plan },
      expiresAt: new Date(Date.now() + (binding.channel === 'google' ? 60_000 : 10 * 60_000)),
    },
  }
}

export async function exchangePanelTransfer(request: Request, code: string, googleState?: string) {
  const host = hostnameFromRequest(request)
  const rawOrigin = request.headers.get('origin')
  if (!rawOrigin || !URL.canParse(rawOrigin) || !/^[\w-]{43}$/.test(code)) return null
  const origin = new URL(rawOrigin)
  if (process.env.NODE_ENV === 'production' && origin.protocol !== 'https:') return null
  const google = origin.hostname === host
  const proof = google ? googleState : origin.hostname
  if (!proof || (!google && !isSharedAppHostname(proof))) return null
  const tenant = await findTenantByHostname(host)
  if (!tenant || tenant.isActive === false || isSharedAppHostname(host)) return null

  // Match the destination, browser proof and expiry in the same atomic consume.
  const [used] = await db.update(authOtpChallenges).set({ consumedAt: new Date() }).where(and(
    eq(authOtpChallenges.target, host),
    eq(authOtpChallenges.channel, google ? 'google' : 'signup'),
    eq(authOtpChallenges.purpose, 'panel_transfer'),
    eq(authOtpChallenges.codeHash, digest(code, proof)),
    sql`${authOtpChallenges.payload}->>'clinicId' = ${tenant.clinicId}`,
    gt(authOtpChallenges.expiresAt, new Date()), isNull(authOtpChallenges.consumedAt),
  )).returning({ payload: authOtpChallenges.payload })
  const payload = used?.payload
  if (!payload || typeof payload !== 'object' || !('userId' in payload) || typeof payload.userId !== 'string') return null
  const [member] = await db.select({ role: clinicMemberships.role }).from(clinicMemberships)
    .innerJoin(users, eq(users.id, clinicMemberships.userId))
    .innerJoin(clinics, eq(clinics.id, clinicMemberships.clinicId))
    .where(and(eq(users.id, payload.userId), eq(clinics.id, tenant.clinicId),
      eq(users.active, true), eq(clinics.isActive, true), eq(clinicMemberships.active, true)))
  if (!member) return null
  const jti = randomUUID()
  await createSession({
    userId: payload.userId, tokenJti: jti, expiresAt: new Date(Date.now() + 8 * 3600_000),
    ipAddress: request.headers.get('x-forwarded-for')?.split(',')[0]?.trim(),
    userAgent: request.headers.get('user-agent') || undefined,
  })
  return {
    token: await signToken({ id: payload.userId, role: member.role, clinicId: tenant.clinicId }, jti),
    path: 'plan' in payload && payload.plan === 'pro' ? '/panel?tab=integrations&upgrade=pro' : '/panel',
  }
}
