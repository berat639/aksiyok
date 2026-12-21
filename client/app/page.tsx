import HomeClient from './HomeClient'
import BusinessGate from './BusinessGate'

export default function Home() {
  return <BusinessGate><HomeClient /></BusinessGate>
}
