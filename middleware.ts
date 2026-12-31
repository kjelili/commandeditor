// middleware.ts — CE-A6/CSP: nonce-based Content-Security-Policy.
//
// The previous CSP allowed `script-src 'unsafe-inline'`, which defeats the main
// purpose of a script CSP (an injected inline <script> would execute). The app
// itself ships NO inline executable scripts — its only inline <script> tags are
// `type="application/ld+json"` data blocks, which CSP script-src does not govern.
// The `'unsafe-inline'` was therefore needed only for Next.js's own framework/
// hydration inline scripts.
//
// This middleware issues a fresh per-request nonce and emits a CSP WITHOUT
// `'unsafe-inline'`. Next.js reads the nonce from the request's CSP header and
// applies it to the inline scripts it generates, so hydration keeps working while
// arbitrary injected inline scripts are blocked. `'strict-dynamic'` lets those
// nonced scripts load the app's own chunks; `https:` remains as a graceful
// fallback for browsers that don't honour strict-dynamic.
//
// NOTE: because the nonce is per-request, pages render dynamically rather than
// from the full static cache. Verify on a preview deployment that hydration and
// all runtime script loading (AI assistant, pdf.js worker, cloud SDKs) work
// before promoting to production.

import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'

export function middleware(_request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64')

  const csp = [
    "default-src 'self'",
    // No 'unsafe-inline'. Nonce + strict-dynamic for scripts; https: fallback.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval' blob: https:`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "img-src 'self' data: blob: https://vercel.live https://*.google.com https://*.googleusercontent.com https://*.gstatic.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    "connect-src 'self' blob: data: https://huggingface.co https://*.huggingface.co https://*.hf.co https://cdn.jsdelivr.net https://unpkg.com https://cdnjs.cloudflare.com https://apis.google.com https://accounts.google.com https://*.googleapis.com https://*.gstatic.com https://*.googleusercontent.com https://api.dropboxapi.com https://content.dropboxapi.com https://www.dropbox.com https://graph.microsoft.com https://login.microsoftonline.com https://oauth2.googleapis.com https://*.vercel-insights.com https://vercel.live https://alice.btc.calendar.opentimestamps.org https://bob.btc.calendar.opentimestamps.org https://finney.calendar.eternitywall.com wss://nos.lol wss://relay.damus.io wss://relay.nostr.band wss://nostr.wine",
    "worker-src 'self' blob: https://unpkg.com https://cdn.jsdelivr.net",
    "child-src 'self' blob: https://docs.google.com https://drive.google.com https://*.google.com",
    "frame-src 'self' blob: https://docs.google.com https://drive.google.com https://*.google.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "upgrade-insecure-requests",
  ].join('; ')

  const requestHeaders = new Headers(_request.headers)
  requestHeaders.set('x-nonce', nonce)
  // Next.js reads the nonce from the request's CSP header to tag its own scripts.
  requestHeaders.set('Content-Security-Policy', csp)

  const response = NextResponse.next({ request: { headers: requestHeaders } })
  response.headers.set('Content-Security-Policy', csp)
  return response
}

export const config = {
  // Apply to all routes EXCEPT static assets (which are not HTML and carry no
  // inline scripts), so the nonce covers every HTML document.
  matcher: [
    {
      source: '/((?!_next/static|_next/image|favicon.ico|manifest.json|icon-.*\\.png|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|woff2?)).*)',
    },
  ],
}
