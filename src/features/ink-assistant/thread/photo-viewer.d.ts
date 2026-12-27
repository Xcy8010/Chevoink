export function photoViewer(options: {
  sheet: HTMLElement
  images: HTMLImageElement[]
  selected: HTMLImageElement
  trigger: HTMLElement
  onClose(): void
  onSend(data: { text: string; file: File; reference?: File }): string | undefined
}): () => void
