import type { ComponentProps } from 'react'
import type TextInput from '@/components/ui/TextInput'
import { cn } from '@/lib/utils'
import '../admin-fields.css'

export default function AdminTextInput({ className, leading, trailing, wrapperAs: Wrapper = 'span', ...props }: ComponentProps<typeof TextInput>) {
  return (
    <Wrapper className={cn('admin-text-input flex min-w-0 w-full items-center gap-3 rounded-md border border-[var(--border-strong)] bg-[var(--surface-default)] px-4 text-sm text-[var(--text-secondary)]', className)}>
      {leading}
      <input className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[var(--text-primary)]" {...props} />
      {trailing}
    </Wrapper>
  )
}
