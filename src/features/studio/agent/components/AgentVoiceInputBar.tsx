import { VoiceWave } from './VoiceWave'
import { useDictationShortcut } from '../../use-dictation-shortcut'
import { ArrowUp, Download, LoaderCircle, Mic, Square, Trash2, X } from 'lucide-react'
import type { useVoiceInput } from '../hooks/useVoiceInput'
import { VOICE_MODEL_DOWNLOAD_BYTES } from '../voice/speech-engine'

export type AgentVoiceInputBarProps = {
  voice: ReturnType<typeof useVoiceInput>
  /** Pass the engine's formatted total download size; no model size is guessed here. */
  modelSizeLabel?: string
  allowSend?: boolean
}

const roundButton = 'inline-flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-full text-[var(--text-primary)] transition-colors hover:bg-[var(--surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--border-subtle)] disabled:cursor-not-allowed disabled:opacity-40'

export function AgentVoiceInputBar({ voice, allowSend, modelSizeLabel = `${Math.ceil(VOICE_MODEL_DOWNLOAD_BYTES / 1_000_000)} MB` }: AgentVoiceInputBarProps) {
  const { state: status, disabled } = voice
  const shortcut = useDictationShortcut(status === 'recording')
  const busy = ['checking', 'requesting-permission', 'transcribing', 'deleting'].includes(status)
  const unavailable = voice.packState === 'unavailable'
  const incomplete = voice.packState === 'incomplete'
  const showDownload = !unavailable && (status === 'needs-download' || (status === 'error' && !voice.modelReady))
  const seconds = Math.min(60, Math.max(0, Math.floor(voice.elapsed)))
  const time = `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`
  const busyLabel = status === 'transcribing' ? '正在转写' : status === 'requesting-permission' ? '' : status === 'deleting' ? '正在删除语音包' : '正在检查语音包'

  return (
    <div className="w-full min-w-0 text-[var(--text-primary)]" aria-label="语音输入">
      {showDownload && (
        <p className="mb-2 px-1 text-xs leading-relaxed text-[var(--text-secondary)]">
          {incomplete ? '仅补齐缺失或损坏的语音文件。' : <>首次使用需下载设备端语音包{modelSizeLabel ? `（约 ${modelSizeLabel}）` : ''}，建议连接 Wi-Fi。音频不离开设备，下载完成后点击麦克风开始录音。</>}
        </p>
      )}
      {voice.error && <p role="alert" className="mb-2 break-words px-1 text-xs leading-relaxed text-[var(--text-secondary)]">{voice.error}</p>}
      <div className="flex min-h-11 w-full min-w-0 items-center gap-2">
        <button type="button" className={roundButton} aria-label="取消语音输入" title="取消听写" onClick={voice.cancel}>
          <X size={20} aria-hidden="true" />
        </button>
        <div className="flex min-w-0 flex-1 items-center justify-center gap-3">
          {status === 'recording' || status === 'requesting-permission' ? (
            <>
              {status === 'recording' && <VoiceWave levels={voice.levels}/>}
              <span className={seconds<50 ? 'sr-only' : 'shrink-0 text-sm tabular-nums'} aria-label={status === 'requesting-permission' ? '麦克风准备中，尚未录音' : `录音时间 ${time}，最多一分钟`}>{time}</span>
            </>
          ) : status === 'downloading' ? (
            <div className="min-w-0 flex-1 px-1">
              <div className="mb-1 flex justify-between gap-2 text-xs text-[var(--text-secondary)]"><span>{voice.progress <= 0 ? '正在连接下载' : voice.progress >= 0.999 ? '正在完成下载与校验' : '正在下载语音包'}</span><span>{voice.progress > 0 ? `${(Math.min(voice.progress < 1 ? 99.9 : 100, voice.progress * 100)).toFixed(1)}%` : '…'}</span></div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]" role="progressbar" aria-label="语音包下载进度" aria-valuenow={voice.progress} aria-valuemin={0} aria-valuemax={1}>
                <div className="h-full rounded-full bg-[var(--text-secondary)]" style={{ width: `${voice.progress * 100}%` }} />
              </div>
            </div>
          ) : (
            <span role="status" className="text-center text-xs text-[var(--text-secondary)]">{busy ? busyLabel : showDownload ? '仅在此设备使用' : '录音只转为草稿，不会发送'}</span>
          )}
        </div>
        {status === 'recording' ? (
          <><button type="button" className={roundButton} aria-label="停止录音并转写" {...shortcut} onClick={() => void voice.stop()}>
            <span className="grid h-7 w-7 place-items-center rounded-full border border-current"><Square size={11} fill="currentColor" aria-hidden="true" /></span>
          </button>
          {allowSend && <button type="button" className={roundButton} aria-label="发送听写消息" onClick={() => void voice.stop('send')}>
            <span className="grid h-9 w-9 place-items-center rounded-full bg-[#00a2ef] text-white"><ArrowUp size={22}/></span>
          </button>}</>
        ) : busy || status === 'downloading' ? (
          <div className="flex h-11 w-11 shrink-0 items-center justify-center" aria-hidden="true"><LoaderCircle size={20} className="animate-spin motion-reduce:animate-none" /></div>
        ) : unavailable ? (
          <button type="button" className="min-h-11 text-sm" onClick={voice.retryCheck}>重新检查</button>
        ) : showDownload ? (
          <button type="button" className={roundButton} disabled={disabled} aria-label={incomplete ? '修复设备端语音包' : '下载设备端语音包'} onClick={() => void voice.download()}><Download size={20} aria-hidden="true" /></button>
        ) : (
          <button type="button" className={roundButton} disabled={disabled} aria-label="开始录音" {...shortcut} onClick={() => void voice.start()}><Mic size={20} aria-hidden="true" /></button>
        )}
        {voice.modelReady && (status === 'idle' || status === 'error') && (
          <button type="button" className={roundButton} disabled={disabled} aria-label="删除设备端语音包" title="删除设备端语音包" onClick={() => void voice.removeModel()}><Trash2 size={18} aria-hidden="true" /></button>
        )}
      </div>
    </div>
  )
}
