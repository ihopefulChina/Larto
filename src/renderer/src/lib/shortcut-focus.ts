import type { ShortcutContext } from '@shared/shortcuts'
import { invoke } from './bridge'

// A ref cleanup is also required when removing the currently focused control
// without a blur (closing settings or switching devices).
function scopedKeys(context: ShortcutContext) {
  return (element: HTMLElement | null) => {
    if (!element) return
    let active = false
    const update = (value: boolean) => {
      if (active === value) return
      active = value
      void invoke('app:shortcutContext', active ? context : 'normal').catch(() => {})
    }
    const focus = () => update(true)
    const blur = () => update(false)
    element.addEventListener('focus', focus)
    element.addEventListener('blur', blur)
    // A background shell can change activeElement without firing focus.
    // Establish the recorder's scope synchronously in the same commit.
    if (context === 'record') element.focus({ preventScroll: true })
    if (document.activeElement === element) focus()
    return () => {
      element.removeEventListener('focus', focus)
      element.removeEventListener('blur', blur)
      blur()
    }
  }
}

export const resizeKeys = scopedKeys('resize')
export const recordKeys = scopedKeys('record')
