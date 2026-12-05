import { ChapterCompositionError, composeChapterBody as compose } from '../../../../shared/structure/chapter-composition.js'
import { DataAccessError } from '../../prisma.js'

/** Preserve the existing API error contract while sharing execution with devices. */
export function composeWithChapterError<T>(work: () => T): T {
  try {
    return work()
  } catch (error) {
    if (error instanceof ChapterCompositionError) throw new DataAccessError(error.status, error.code, error.message)
    throw error
  }
}

export function composeChapterBody(...args: Parameters<typeof compose>) {
  return composeWithChapterError(() => compose(...args))
}
