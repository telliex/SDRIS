import type { ReactNode } from 'react';
import Link from 'next/link';
import './styles.css';

export const metadata = {
  title: 'SDRIS',
  description: 'Server Diagnostic & Repair Intelligence System',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top">
          <Link href="/" className="brand">
            SDRIS
          </Link>
          <nav>
            <Link href="/import">Import logs</Link>
            <Link href="/batches">History</Link>
          </nav>
          <span className="badge">MVP v1 · synthetic data only</span>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
