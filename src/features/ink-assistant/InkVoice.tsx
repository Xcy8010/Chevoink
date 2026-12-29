import { VoiceWave } from '@/features/studio/agent/components/VoiceWave'
import { useDictationShortcut } from '@/features/studio/use-dictation-shortcut'
import { ArrowUp, Download, LoaderCircle, Mic, X } from 'lucide-react'
import type { VoiceInputController } from '@/features/studio/agent/hooks/useVoiceInput'
import { VOICE_MODEL_DOWNLOAD_BYTES } from '@/features/studio/agent/voice/speech-engine'

export function InkVoice({ voice }: { voice: VoiceInputController }) {
  const { state, packState, checkingRequested } = voice
  const shortcut = useDictationShortcut(state === 'recording')
  if (state === 'idle' || state === 'deleting' || state === 'checking' && !checkingRequested) {
    return <button id="ink-mic" type="button" className="ib" aria-label="语音输入" {...shortcut}
      disabled={voice.disabled || state === 'deleting'} onClick={() => void voice.start()}><Mic/></button>
  }

  const download = state === 'needs-download'
  const recording = state === 'recording'
  const size = Math.ceil(VOICE_MODEL_DOWNLOAD_BYTES / 1_000_000)
  const label = download ? packState === 'incomplete' ? '补齐本机语音包' : '下载设备端语音包（约 ' + size + ' MB）'
    : recording ? '录音中 ' + voice.elapsed + ' / 60 秒'
    : state === 'requesting-permission' ? '正在请求麦克风权限'
    : state === 'transcribing' ? '正在设备上转写'
    : state === 'downloading' ? '正在下载语音包 ' + Math.floor(voice.progress * 100) + '%'
    : voice.error || '正在检查语音包'
  const initializing = state === 'checking' || state === 'requesting-permission'
  return <div className="ink-voice" data-recording={recording || undefined}>
    <button type="button" className="ib" aria-label="取消语音输入" title="取消听写" onClick={voice.cancel}><X/></button>
    {recording ? <>
      <VoiceWave levels={voice.levels}/>
      <span className="ink-duration" role="timer" aria-label={label}>{voice.elapsed>=50 ? (60-voice.elapsed)+'s' : null}</span>
      <button type="button" className="ib ink-voice-stop" aria-label="停止录音并转写" {...shortcut}
        onClick={() => void voice.stop()}><i aria-hidden/></button>
      <button type="button" className="ib ink-voice-send" aria-label="发送听写消息" title="发送听写消息"
        onClick={() => void voice.stop('send')}><ArrowUp/></button>
    </> : <span role="status">{label}</span>}
    {(initializing || state === 'transcribing') && <LoaderCircle className="ink-voice-spinner" aria-hidden/>}
    {download && <button type="button" className="ib" aria-label="下载设备端语音包" title="下载设备端语音包"
      onClick={() => void voice.download()}><Download/></button>}
    {state === 'error' && <button type="button" onClick={voice.retryCheck}>重新检查</button>}
  </div>
}
