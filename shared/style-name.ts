export function styleNameKey(name: string) {
  return name.trim().normalize('NFKC').toLowerCase()
}

export function nextStyleName(title: string, names: string[]) {
  const root = '《' + title.trim().replace(/^《(.*)》$/u, '$1').slice(0, 146) + '》文笔'
  const taken = new Set(names.map(styleNameKey))
  if (!taken.has(styleNameKey(root))) return root
  let i = 1
  while (taken.has(styleNameKey(root + i))) i++
  return root + i
}
