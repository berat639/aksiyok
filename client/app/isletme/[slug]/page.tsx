import { notFound } from 'next/navigation'
import HomeClient from '@/app/HomeClient'
import { fetchBackend } from '@/lib/backend-request'
import { fallbackBusinessHost } from '@/lib/fallback-business'
import { forwardingHeaders } from '@/lib/forwarded-request'

export default async function BusinessAssistantPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const hostname = fallbackBusinessHost(slug)
  if (!hostname) notFound()
  if (process.env.NODE_ENV === 'production' && !process.env.INTERNAL_PROXY_SECRET?.trim()) {
    throw new Error('İşletme adresi doğrulaması yapılandırılmamış.')
  }
  const response = await fetchBackend('/api/public/address', {
    headers: forwardingHeaders(hostname, 'https'),
    cache: 'no-store',
  })
  if (response.status === 404) notFound()
  if (!response.ok) throw new Error('İşletme adresi doğrulanamadı.')
  const address = await response.json()
  if (address.hostname !== hostname || !address.clinicId) notFound()
  return <HomeClient />
}
