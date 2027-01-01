import type {Metadata, Viewport} from 'next';
import localFont from 'next/font/local';
import './globals.css';
import { THEME_COLORS, themeInitScript } from '@/lib/theme';

// Font files are part of the repository, so that the build doesn't depend on Google Fonts.
// Both are licensed under the SIL OFL 1.1, which must ship with them: see public/licenses.
const inter = localFont({ src: './fonts/inter-latin-variable.woff2', weight: '100 900', variable: '--font-inter', display: 'swap' });
const fredoka = localFont({ src: './fonts/fredoka-latin-700.woff2', weight: '700', variable: '--font-fredoka', display: 'swap' });

export const metadata: Metadata = {
  title: 'Rainbow Timer',
  description: 'A visual timer app with a rainbow dial.',
  manifest: '/manifest.json',
  robots: { index: false, follow: false },
  icons: {
    icon: [
        { url: '/favicon.ico', sizes: 'any' },
        { url: '/icon-192.png', type: 'image/png', sizes: '192x192' },
        { url: '/icon-512.png', type: 'image/png', sizes: '512x512' }
    ],
    apple: '/apple-touch-icon.png',
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: THEME_COLORS.light },
    { media: '(prefers-color-scheme: dark)', color: THEME_COLORS.dark },
  ],
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // data-theme is set by the init script before hydration
    <html lang="en" className={`${inter.variable} ${fredoka.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className="font-body antialiased">
        {children}
      </body>
    </html>
  );
}
