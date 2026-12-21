export const BUSINESS_SUFFIX = '.aksatmaz.com'
const reserved = new Set([
  'aksatmaz', 'www', 'api', 'app', 'panel', 'admin', 'login', 'kayit', 'asistan',
  'ns', 'ns1', 'ns2', 'dns', 'mail', 'webmail', 'smtp', 'pop', 'pop3', 'imap',
  'autoconfig', 'autodiscover', 'ftp', 'cdn', 'static', 'assets', 'ws', 'auth',
  'dokploy', 'traefik', 'support', 'status', 'dev', 'test', 'staging',
])

export function businessLabel(name: string): string {
  return name.toLowerCase().replace(/ı/g, 'i').normalize('NFD').replace(/[^a-z0-9]/g, '').slice(0, 63)
}

export function addressError(label: string): string | null {
  if (!/^[a-z0-9]{1,63}$/.test(label)) {
    return 'Adres için en fazla 63 küçük İngilizce harf veya rakam kullanın.'
  }
  return reserved.has(label) ? 'Bu adres sisteme ayrılmış. Farklı bir adres seçin.' : null
}

export const addressTaken = 'Bu web adresi kullanılıyor. Lütfen farklı bir adres seçin.'
