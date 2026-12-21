export function assistantApiPath(path: string): string {
  if (typeof window === 'undefined') return path
  const match = /^\/isletme\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\/?$/.exec(window.location.pathname)
  return match ? `/isletme/${match[1]}${path}` : path
}

export function assistantLogoPath(path: string): string {
  if (typeof window === 'undefined' || !/^\/isletme\/[a-z0-9-]+\/?$/.test(window.location.pathname)) return path
  if (path.startsWith('/uploads/')) return assistantApiPath(`/api/branding/legacy/${path.slice('/uploads/'.length)}`)
  if (path.startsWith('/api/branding/logo/')) return assistantApiPath(path)
  return path
}
