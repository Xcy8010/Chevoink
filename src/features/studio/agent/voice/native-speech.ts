type NativeStatus = { ready: boolean; checking?: boolean; checkFailed?: boolean; incomplete?: boolean; sdkReady: boolean; busy?: boolean; downloadBytes: number };
type Listener = { remove(): Promise<void> };
type NativeSpeech = {
  status(options?: { retry: boolean }): Promise<NativeStatus>;
  onStatusChanged?: (listener: () => void) => Promise<Listener>;
  download(): Promise<{ ready: boolean }>;
  transcribe(options: { pcmBase64: string; sampleRate: number }): Promise<{ text: string }>;
  cancel(): Promise<void>;
  deleteModel(): Promise<{ ready: boolean }>;
  addListener(event: 'progress', listener: (event: { progress: number }) => void): Promise<Listener>;
};
let detection: Promise<NativeSpeech | undefined> | undefined;

export function getNativeSpeech(): Promise<NativeSpeech | undefined> {
  detection ??= import('@capacitor/core').then(({ Capacitor, registerPlugin }) => {
    if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('ChevoinkSpeech')) return undefined;
    const proxy = registerPlugin<NativeSpeech & {
      addListener(event: 'modelStatusChanged', listener: () => void): Promise<Listener>
    }>('ChevoinkSpeech');
    // Capacitor's Proxy synthesizes a function for EVERY unknown property, including
    // `then`. Resolving that proxy through a Promise invokes a nonexistent native
    // then() method and never settles. Return an explicit non-thenable facade.
    return {
      status: options => options ? proxy.status(options) : proxy.status(),
      onStatusChanged: listener => proxy.addListener('modelStatusChanged', listener),
      download: () => proxy.download(),
      transcribe: options => proxy.transcribe(options),
      cancel: () => proxy.cancel(),
      deleteModel: () => proxy.deleteModel(),
      addListener: (event, listener) => proxy.addListener(event, listener),
    };
  });
  return detection;
}

export async function nativeOperation<T>(native: NativeSpeech, action: () => Promise<T>, signal?: AbortSignal, timeoutMs = 180_000, cancelOnTimeout = true): Promise<T> {
  if (signal?.aborted) throw new DOMException('语音操作已取消', 'AbortError');
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => { if (cancelOnTimeout) void native.cancel().catch(() => {}); reject(new DOMException('语音操作已取消', 'AbortError')); };
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => { if (cancelOnTimeout) void native.cancel().catch(() => {}); reject(new DOMException('原生语音操作超时', 'TimeoutError')); }, timeoutMs);
  });
  try { return await Promise.race([action(), cancelled]); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}

/** Older app versions have no completion notification. Poll only while startup is pending. */
export async function checkNativeSpeech(native: NativeSpeech, signal?: AbortSignal): Promise<boolean> {
  const read = (retry: boolean) => nativeOperation(native, () => native.status({ retry }), signal, 3000, false)
  let status = await read(true)
  const pending = () => status.checking || (!status.ready && status.busy)
  if (pending()) {
    let wake: (() => void) | undefined
    const notify = () => wake?.()
    const listener = native.onStatusChanged?.(notify).catch(() => undefined)
    // A slow but responsive device may take minutes to hash the model. Time
    // out individual bridge calls, never an installation still in progress.
    const started = Date.now()
    try {
      while (pending()) {
        signal?.throwIfAborted()
        await new Promise<void>(resolve => {
          const timer = setTimeout(notify, Date.now() - started < 30_000 ? 400 : 2000)
          wake = () => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', notify)
            wake = undefined
            resolve()
          }
          signal?.addEventListener('abort', notify, { once: true })
        })
        status = await read(false)
      }
    } finally {
      void listener?.then(handle => handle?.remove()).catch(() => {})
    }
  }
  if (status.checkFailed || !status.sdkReady) throw new Error('无法检查设备端语音组件。')
  if (status.incomplete) throw new DOMException('本机语音包不完整', 'VoicePackIncomplete')
  return status.ready
}

export async function prepareNativeSpeech(native: NativeSpeech, progress: (value: number) => void, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new DOMException('语音操作已取消', 'AbortError');
  const listener = await native.addListener('progress', event => { try { progress(Math.max(0, Math.min(1, event.progress))); } catch { /* UI only */ } });
  try {
    const result = await nativeOperation(native, () => native.download(), signal, 15 * 60_000)
    if (!result.ready) throw new Error('设备端尚未完成语音包安装。')
  }
  finally { await listener.remove(); }
}

export async function transcribeNativeSpeech(native: NativeSpeech, pcm: { pcmBase64: string; sampleRate: number }, signal?: AbortSignal): Promise<string> {
  const result = await nativeOperation(native, () => native.transcribe(pcm), signal);
  return result.text;
}
