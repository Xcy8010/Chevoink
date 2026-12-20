import { z } from 'zod'

// Lists travel as comma-separated query parameters. Saved selections and batch
// requests retain the scalar shape for one value and use arrays for several.
export function filterSelection<const T extends string>(choices: readonly T[]) {
  const item = z.enum(choices)
  return z.union([item, z.array(item).min(1).max(choices.length)
    .refine(values => new Set(values).size === values.length, '筛选项重复')])
}

export function querySelection<const T extends string>(choices: readonly T[]) {
  return z.string().transform(value => selectionValues(value)).pipe(filterSelection(choices))
}

export function selectionValues(value: string) {
  return value.includes(',') ? value.split(',') : value
}

export function matchesSelection(value: string, key: string) {
  return !value || value === 'all' || value.split(',').includes(key)
}
