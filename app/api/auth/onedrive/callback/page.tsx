'use client'

// OAuth callback for the Cloud Storage connector (onedrive).
// Web flow (PKCE authorization-code): the provider redirects here with a
// single-use ?code=…&state=… in the QUERY string. We relay the code + state to
// the opener, which validates the state and exchanges the code (with the PKCE
// verifier) for a token. No token ever appears in a URL, and nothing touches a
// server — this page runs entirely client-side.
//
// Desktop flow is unchanged (loopback relay); relayToDesktopIfNeeded handles it.

import { useEffect } from 'react'
import { relayToDesktopIfNeeded } from '@/lib/cloudDesktopAuth'

export default function CallbackPage() {
  useEffect(() => {
    try {
      if (relayToDesktopIfNeeded('onedrive')) return
      const params = new URLSearchParams(window.location.search)
      const code = params.get('code')
      const state = params.get('state')
      const error = params.get('error_description') || params.get('error')
      if (window.opener) {
        window.opener.postMessage({
          type: 'oauth_callback',
          provider: 'onedrive',
          code,
          state,
          error,
        }, window.location.origin)
      }
    } finally {
      window.close()
    }
  }, [])

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', fontFamily: 'sans-serif', color: '#374151' }}>
      Authenticating… you can close this window.
    </div>
  )
}
