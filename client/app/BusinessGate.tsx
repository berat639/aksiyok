import { headers } from 'next/headers'
import { fetchBackend } from '@/lib/backend-request'
import { forwardingHeaders } from '@/lib/forwarded-request'
import depth from '@/styles/clinic-depth.module.css'

export default async function BusinessGate({ children }: { children: React.ReactNode }) {
  const incoming = await headers()
  const host = incoming.get('host') || ''
  const response = await fetchBackend('/api/public/address', {
    headers: forwardingHeaders(host, incoming.get('x-forwarded-proto') || 'https'),
    cache: 'no-store',
  })
  if (response.status === 404) {
    return (
      <main style={{ display: 'grid', minHeight: '100vh', placeItems: 'center', padding: 16 }}>
        <section className={depth.card}>
          <h1>İşletme bulunamadı</h1>
          <p>Bu web adresine bağlı aktif bir işletme bulunamadı.</p>
        </section>
      </main>
    )
  }
  if (!response.ok) throw new Error('İşletme adresi kontrol edilemedi.')
  const address = await response.json()
  if (!address.shared && (!address.clinicId || address.hostname !== host.toLowerCase().split(':')[0])) {
    throw new Error('İşletme adresi eşleşmedi.')
  }
  return children
}
