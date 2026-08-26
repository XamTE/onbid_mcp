import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: '온비드 공매 MCP',
  description: '사용자별 공공데이터포털 키를 사용하는 읽기 전용 온비드 MCP',
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="ko">
      <body style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 760, margin: '64px auto', padding: '0 24px', lineHeight: 1.65 }}>
        {children}
      </body>
    </html>
  );
}
