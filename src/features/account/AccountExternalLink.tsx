import type { ComponentPropsWithoutRef } from 'react'
import { isNativeApp, openExternalUrl } from '@/lib/native-app'

export default function AccountExternalLink({ onClick, ...props }: ComponentPropsWithoutRef<'a'>) {
  return <a {...props} target="_blank" rel="noopener noreferrer" onClick={event => {
    onClick?.(event)
    if (!event.defaultPrevented && isNativeApp()) {
      event.preventDefault()
      openExternalUrl(event.currentTarget.href)
    }
  }} />
}
