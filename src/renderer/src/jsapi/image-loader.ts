import { JSAPI_CHANNEL, type GuestToHost, type HostToGuest } from '@shared/jsapi'
import { IMAGE_TIMEOUT, type ImagePreview, type PreviewContent } from '@shared/image-preview'
import { invoke } from '@/lib/bridge'
import { useSimulator } from '@/store/simulator'

/** Load one slide. Closing, navigating and replacing even the same URL revoke its save handle. */
export function loadSlide(
  id: string,
  preview: ImagePreview,
  display: (value: PreviewContent) => void
) {
  const url = preview.urls[preview.current]!
  const view = useSimulator.getState().webview
  const guest =
    url.startsWith('blob:') || (/^https?:/.test(url) && Object.keys(preview.header).length > 0)
  let disposed = false
  let timeout: ReturnType<typeof setTimeout> | undefined
  const send = (msg: HostToGuest) => view?.send(JSAPI_CHANNEL, msg)
  const load = async (input: string | Uint8Array) => {
    if (disposed) return
    try {
      const result = await invoke('image:load', { id, input, save: preview.allowSave })
      if (!disposed) display(result)
    } catch {
      if (!disposed) display({ status: 'failed' })
    }
  }
  const receive = (event: Electron.IpcMessageEvent) => {
    if (disposed || event.channel !== JSAPI_CHANNEL) return
    const msg = event.args[0] as GuestToHost | undefined
    if (msg?.kind !== 'imageBytes' || msg.id !== id) return
    clearTimeout(timeout)
    view?.removeEventListener('ipc-message', receive)
    if (typeof msg.body === 'string') display({ status: msg.body })
    else void load(msg.body)
  }
  const cancel = () => {
    clearTimeout(timeout)
    view?.removeEventListener('ipc-message', receive)
    if (guest && view?.isConnected) void send({ kind: 'cancelImage', id })?.catch(() => {})
  }
  const fail = () => {
    if (disposed) return
    cancel()
    display({ status: 'failed' })
  }
  if (!guest) void load(url)
  else if (view?.isConnected) {
    timeout = setTimeout(fail, IMAGE_TIMEOUT + 1000)
    view.addEventListener('ipc-message', receive)
    void send({
      kind: 'readImage',
      id,
      documentId: preview.documentId,
      url,
      header: preview.header
    })?.catch(fail)
  } else fail()
  return () => {
    disposed = true
    cancel()
    void invoke('image:clear', id).catch(() => {})
  }
}
