import LoginPage from '@/app/login/page'
import { fallbackBusinessHost } from '@/lib/fallback-business'
import { notFound } from 'next/navigation'

export default async function BusinessLoginPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  if (!fallbackBusinessHost(slug)) notFound()
  return <LoginPage />
}
