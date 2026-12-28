import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { Novel } from '../../../shared/contracts'
import StudioSettingsDialog, { type StudioSettingsSection } from '@/features/studio/components/StudioSettingsDialog'
import type { studioDestination } from './ink-destinations'

// An account with no open work can still manage global settings. Do not
// bootstrap a book for a link or expose controls needing a live workspace.
export default function InkSettingsEntry({ destination, novels }: {
  destination: NonNullable<ReturnType<typeof studioDestination>>
  novels: Novel[]
}) {
  const navigate = useNavigate()
  const [section, setSection] = useState<StudioSettingsSection>(destination.section ?? 'personalization')
  const close = () => window.history.state?.idx > 0 ? navigate(-1) : navigate('/', { replace: true })
  if (destination.panel) return <section className="flex h-full flex-col items-center justify-center gap-4">
    <p role="status">还没有可打开的作品，请先选择或创建一部作品。</p>
    <button type="button" className="underline" onClick={close}>返回</button>
  </section>
  return <StudioSettingsDialog open section={section} focus={section === destination.section ? destination.focus : undefined}
    onSectionChange={setSection} onClose={close} perspective="work" onPerspectiveChange={() => undefined}
    autoFollow={false} onAutoFollowChange={() => undefined} novelId="" novels={novels} sessionId={null} />
}
