import type { NovelImportPreviewSummary } from '../../../../shared/contracts/novel-import-preview.js'
import type { ImportSelectionEdit } from '../import-preview-api'

export function defaultImportSelection(summary: NovelImportPreviewSummary): ImportSelectionEdit {
  return {
    expectedManifestRevision: summary.manifestRevision, manifestHash: summary.manifestHash,
    chapters: summary.volumes.flatMap((volume, volumeIndex) => volume.chapters.map((_, chapterIndex) => ({ volumeIndex, chapterIndex }))),
    plans: (summary.plans ?? []).map((_, index) => index), memories: (summary.memories ?? []).map((_, index) => index),
    metadataSelection: { ...summary.metadataSelection },
  }
}

export function hasImportSelection(value: ImportSelectionEdit | null) {
  return !!value && !!(value.chapters.length || value.plans.length || value.memories.length || Object.keys(value.metadataSelection ?? {}).length)
}
