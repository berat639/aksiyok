import BusinessGate from '../BusinessGate'

export default function LoginLayout({ children }: { children: React.ReactNode }) {
  return <BusinessGate>{children}</BusinessGate>
}
