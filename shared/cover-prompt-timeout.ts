// Keep the whole design (including reference analysis and reconnects) inside
// the API proxy's 300s read window. Allow the client time to receive the result.
export const COVER_DESIGN_TIMEOUT_MS = 270_000
export const COVER_DESIGN_CLIENT_TIMEOUT_MS = COVER_DESIGN_TIMEOUT_MS + 20_000
