import type { InkSource } from '../../../../shared/contracts/ink-assistant'
export function messageActions(opts: {
  paper: HTMLElement; log: HTMLElement; thread: HTMLElement; input: HTMLTextAreaElement
  name(): string; openPhoto(image: HTMLImageElement, trigger: HTMLElement): void
  onViewport(): void
  preview?: boolean
  live?(): ReadonlySet<string> | undefined
  onReaction(target: InkSource, emoji: string | null): void
}): {
  record(b: HTMLElement, by: 'ink' | 'user', text: string, topic: string | undefined, source: InkSource, at: string): void
  reference(by: 'ink' | 'user', topic: string): { node: HTMLElement; dispose(): void }
  activity(): Pick<ReturnType<typeof messageActions>, 'record' | 'reference' | 'forget' | 'paint' | 'replyTarget'>
  arrive(id: string): void
  focusedMessages(): Set<string> | undefined
  replyTarget(): InkSource | undefined
  paint(id: string, me?: string | null, ink?: string): void
  forget(id: string): void
  escape(): boolean
  hide(): void
  reset(): void
  dispose(): void
}
