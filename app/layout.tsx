import type { Metadata } from 'next'
import './style.css'

export const metadata: Metadata = {
  title: 'CoOwn',
  description: 'A property ledger for friends.',
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>
}
