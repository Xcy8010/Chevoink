// Older clients stored plaintext releases without a viewer identity or an
// expiry. Never use this data as proof of current reading permission.
export function clearLegacyReaderCache() {
  if (typeof window === 'undefined') return
  try { window.localStorage.removeItem('chevoink-reader-cache') }
  catch { /* Storage can be unavailable in private browsing. */ }
}
