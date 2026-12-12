import { useMutation, useMutationState, useQueryClient } from '@tanstack/react-query'
import { useToast } from '@/components/ui/toast-context'

// A pending choice belongs to this session's query client, even if its tab unmounts.
// Once settled, only the server fields in the query cache determine the icon and count.
export function useReaction(
  kind: 'comment-like' | 'post-like' | 'post-bookmark',
  id: string,
  selected: boolean | undefined,
  count: number,
  submit: (next: boolean) => Promise<void>,
) {
  const client = useQueryClient()
  const toast = useToast()
  const mutationKey = [kind, id]
  const [pending] = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: mutation => Boolean(mutation.state.variables),
  })
  const { mutate } = useMutation({
    mutationKey,
    mutationFn: submit,
    onError: error => toast.error(error instanceof Error ? error.message : '操作失败，请稍后再试'),
  })
  const active = pending ?? Boolean(selected)
  return {
    active,
    count: Math.max(0, count + Number(active) - Number(Boolean(selected))),
    busy: pending !== undefined,
    toggle() {
      if (!client.isMutating({ mutationKey })) mutate(!active)
    },
  }
}
