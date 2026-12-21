import { NextRequest } from 'next/server'
import { requestEphemeralLiveToken } from '@/lib/direct-session'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  return requestEphemeralLiveToken(req)
}

export async function POST(req: NextRequest) {
  return requestEphemeralLiveToken(req)
}
