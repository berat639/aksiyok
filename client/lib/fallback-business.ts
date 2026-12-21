import { addressError, BUSINESS_SUFFIX } from '@/lib/business-address'

export function fallbackBusinessHost(label: string): string | null {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)
    || (!label.includes('-') && addressError(label))) return null
  return label + BUSINESS_SUFFIX
}
