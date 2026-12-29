import type { TaskHistory } from './task-history-query.js'

export type LibraryQuery = {
  page: number
  taskHistory?: TaskHistory
  missing?: 'book' | 'session'
  books?: boolean
  tasks?: boolean
  materials?: 'all' | 'plans' | 'reports'
  settings?: 'characters' | 'world' | 'all'
  session?: string
  title?: string
  details?: boolean
  titleOnly?: boolean
  files?: boolean
  running?: boolean
  novelId?: string
  titles?: string[]
  titleIds?: string[]
  keyword?: string
  chapters?: { index?: number; volume?: number }
}
