export function iconButton(icon: string, label: string, style?: string): HTMLButtonElement
export function renderInlineEmoji(root: HTMLElement, labeled?: boolean): void
export function emoji(face: string, key?: string, defer?: boolean): HTMLSpanElement

export function hasEmojiTile(key?: string): boolean
export function mountPickerEmoji(host: HTMLElement, face: string): () => void
