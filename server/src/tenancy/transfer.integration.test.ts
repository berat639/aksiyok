import { afterAll, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test'
import postgres from 'postgres'

const testUrl = process.env.TRANSFER_TEST_DATABASE_URL
const suite = testUrl ? describe : describe.skip
const clinicA = '10000000-0000-4000-8000-000000000001'
const clinicB = '10000000-0000-4000-8000-000000000002'
const userId = '20000000-0000-4000-8000-000000000001'

suite('panel transfer integration', () => {
  const schema = `transfer_test_${crypto.randomUUID().replaceAll('-', '')}`
  const previousDatabaseUrl = process.env.DATABASE_URL
  let sql: ReturnType<typeof postgres>
  let transfer: typeof import('./transfer')
  let db: typeof import('../db/client').db
  let challenges: typeof import('../db/schema').authOtpChallenges
  let closeDb: typeof import('../db/client').closeDb

  beforeAll(async () => {
    sql = postgres(testUrl!, { max: 1 })
    await sql.unsafe(`CREATE SCHEMA "${schema}"`)
    await sql.unsafe(`SET search_path TO "${schema}"`)
    await sql.unsafe(`
      CREATE TABLE clinics (id uuid PRIMARY KEY, is_active boolean NOT NULL, business_template text NOT NULL);
      CREATE TABLE clinic_domains (
        clinic_id uuid NOT NULL, hostname text NOT NULL, is_active boolean NOT NULL,
        is_primary boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE users (
        id uuid PRIMARY KEY, email text NOT NULL, phone text, password_hash text NOT NULL, name text NOT NULL,
        avatar text, role text NOT NULL DEFAULT 'calisan', specialty text, color text,
        active boolean NOT NULL, is_platform_admin boolean NOT NULL DEFAULT false,
        google_sub text, phone_verified_at timestamptz, email_verified_at timestamptz,
        last_login_at timestamptz, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
      );
      CREATE TABLE clinic_memberships (
        clinic_id uuid NOT NULL, user_id uuid NOT NULL, role text NOT NULL, active boolean NOT NULL,
        created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now()
      );
      CREATE TABLE auth_otp_challenges (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), target text NOT NULL, channel text NOT NULL,
        purpose text NOT NULL, code_hash text NOT NULL, payload jsonb, attempts integer NOT NULL DEFAULT 0,
        expires_at timestamptz NOT NULL, consumed_at timestamptz, ip_address text, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE user_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, token_jti text NOT NULL,
        ip_address text, user_agent text, expires_at timestamptz NOT NULL, created_at timestamptz DEFAULT now()
      )
    `)
    await sql`INSERT INTO clinics VALUES (${clinicA}, true, 'general'), (${clinicB}, true, 'general')`
    await sql`INSERT INTO clinic_domains (clinic_id, hostname, is_active) VALUES (${clinicA}, 'alpha.aksatmaz.com', true), (${clinicB}, 'beta.aksatmaz.com', true)`
    await sql`INSERT INTO users (id, email, password_hash, name, active) VALUES (${userId}, 'test@example.test', ${await Bun.password.hash('fixture-password')}, 'Test', true)`
    await sql`INSERT INTO clinic_memberships (clinic_id, user_id, role, active) VALUES (${clinicA}, ${userId}, 'yonetici', true)`
    const url = new URL(testUrl!)
    url.searchParams.set('options', `-csearch_path=${schema}`)
    process.env.DATABASE_URL = url.toString()
    ;({ db, closeDb } = await import('../db/client'))
    ;({ authOtpChallenges: challenges } = await import('../db/schema'))
    transfer = await import('./transfer')
  })

  afterAll(async () => {
    await closeDb?.()
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previousDatabaseUrl
    if (sql) {
      await sql.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      await sql.end()
    }
  })

  const request = (host: string, origin: string) => new Request(`https://${host}/api/auth/transfer`, {
    headers: { host, origin },
  })

  test('binds signup to the source and business, and consumes the code only once', async () => {
    const issued = transfer.newPanelTransfer('alpha.aksatmaz.com', userId, clinicA, 'demo', {
      channel: 'signup', proof: 'aksatmaz.com',
    })
    await db.insert(challenges).values(issued.row)
    expect(await transfer.exchangePanelTransfer(request('aksatmaz.com', 'https://aksatmaz.com'), issued.code, undefined, 'beta.aksatmaz.com')).toBeNull()
    expect(await transfer.exchangePanelTransfer(request('aksatmaz.com', 'https://other.example'), issued.code, undefined, 'alpha.aksatmaz.com')).toBeNull()
    const result = await transfer.exchangePanelTransfer(request('aksatmaz.com', 'https://aksatmaz.com'), issued.code, undefined, 'alpha.aksatmaz.com')
    expect(result?.path).toBe('/panel')
    expect(await transfer.exchangePanelTransfer(request('aksatmaz.com', 'https://aksatmaz.com'), issued.code, undefined, 'alpha.aksatmaz.com')).toBeNull()
  })

  test('preserves subdomain transfers and rejects expired or cross-business transfers', async () => {
    const old = transfer.newPanelTransfer('alpha.aksatmaz.com', userId, clinicA, 'pro', {
      channel: 'signup', proof: 'aksatmaz.com',
    })
    const expired = transfer.newPanelTransfer('alpha.aksatmaz.com', userId, clinicA, 'demo', {
      channel: 'signup', proof: 'aksatmaz.com',
    })
    expired.row.expiresAt = new Date(Date.now() - 1_000)
    const wrongClinic = transfer.newPanelTransfer('alpha.aksatmaz.com', userId, clinicB, 'demo', {
      channel: 'signup', proof: 'aksatmaz.com',
    })
    await db.insert(challenges).values([old.row, expired.row, wrongClinic.row])
    expect((await transfer.exchangePanelTransfer(request('alpha.aksatmaz.com', 'https://aksatmaz.com'), old.code))?.path).toContain('upgrade=pro')
    expect(await transfer.exchangePanelTransfer(request('aksatmaz.com', 'https://aksatmaz.com'), expired.code, undefined, 'alpha.aksatmaz.com')).toBeNull()
    expect(await transfer.exchangePanelTransfer(request('aksatmaz.com', 'https://aksatmaz.com'), wrongClinic.code, undefined, 'alpha.aksatmaz.com')).toBeNull()
  })

  test('requires the Google state and an active membership', async () => {
    const issued = transfer.newPanelTransfer('alpha.aksatmaz.com', userId, clinicA, 'demo', {
      channel: 'google', proof: 'correct-state',
    })
    await db.insert(challenges).values(issued.row)
    const req = request('aksatmaz.com', 'https://aksatmaz.com')
    expect(await transfer.exchangePanelTransfer(req, issued.code, 'wrong-state', 'alpha.aksatmaz.com', 'google')).toBeNull()
    expect(await transfer.exchangePanelTransfer(req, issued.code, 'correct-state', 'alpha.aksatmaz.com', 'google')).not.toBeNull()
    const noMembership = transfer.newPanelTransfer('beta.aksatmaz.com', userId, clinicB, 'demo', {
      channel: 'google', proof: 'correct-state',
    })
    await db.insert(challenges).values(noMembership.row)
    expect(await transfer.exchangePanelTransfer(req, noMembership.code, 'correct-state', 'beta.aksatmaz.com', 'google')).toBeNull()
  })

  test('password login selects the requested business and rejects another business', async () => {
    const { authPlugin } = await import('../api/auth')
    const login = (businessHostname: string) => authPlugin.handle(new Request('https://aksatmaz.com/api/auth/login', {
      method: 'POST',
      headers: { host: 'aksatmaz.com', 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'test@example.test', password: 'fixture-password', businessHostname }),
    }))
    const rejected = await login('beta.aksatmaz.com')
    expect(rejected.status).toBe(403)
    const accepted = await login('alpha.aksatmaz.com')
    expect(accepted.status).toBe(200)
    expect((await accepted.json()).clinicId).toBe(clinicA)
    const cookie = accepted.headers.get('set-cookie')?.split(';')[0]
    expect(cookie).toContain('token=')
    const me = await authPlugin.handle(new Request('https://aksatmaz.com/api/auth/me', {
      headers: { host: 'aksatmaz.com', cookie: cookie! },
    }))
    expect(me.status).toBe(200)
    expect((await me.json()).clinicId).toBe(clinicA)
  })

  test('Google login returns to the shared domain with a state-bound business transfer', async () => {
    const previous = {
      GOOGLE_OAUTH_CLIENT_ID: process.env.GOOGLE_OAUTH_CLIENT_ID,
      GOOGLE_OAUTH_CLIENT_SECRET: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
      GOOGLE_AUTH_REDIRECT_URI: process.env.GOOGLE_AUTH_REDIRECT_URI,
    }
    process.env.GOOGLE_OAUTH_CLIENT_ID = 'fixture-client'
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'fixture-secret'
    process.env.GOOGLE_AUTH_REDIRECT_URI = 'https://axamaz.com/api/auth/google/callback'
    spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ access_token: 'fixture-access-token' }))
      .mockResolvedValueOnce(Response.json({ sub: 'google-test', email: 'test@example.test', email_verified: true }))
    try {
      const { googleAuthPlugin } = await import('../api/google-auth')
      const started = await googleAuthPlugin.handle(new Request('https://aksatmaz.com/api/auth/google/start?mode=login&business=alpha', {
        headers: { host: 'aksatmaz.com' },
      }))
      expect(started.status).toBe(302)
      const state = new URL(started.headers.get('location')!).searchParams.get('state')!
      expect(started.headers.get('set-cookie')).toContain(`google_login=${state}`)
      const callback = await googleAuthPlugin.handle(new Request(`https://axamaz.com/api/auth/google/callback?code=fixture&state=${state}`, {
        headers: { host: 'axamaz.com' },
      }))
      expect(callback.status).toBe(302)
      const destination = new URL(callback.headers.get('location')!)
      expect(destination.origin + destination.pathname).toBe('https://aksatmaz.com/isletme/alpha/login')
      const hash = new URLSearchParams(destination.hash.slice(1))
      expect(hash.get('kanal')).toBe('google')
      const result = await transfer.exchangePanelTransfer(
        request('aksatmaz.com', 'https://aksatmaz.com'), hash.get('aktar')!, state, 'alpha.aksatmaz.com', 'google',
      )
      expect(result?.path).toBe('/panel')
    } finally {
      mock.restore()
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  })
})
