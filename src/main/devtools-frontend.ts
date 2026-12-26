/**
 * Snippets injected into the docked DevTools frontend (a devtools:// page we own).
 * Keep frontend display and inspect-mode toggles in sync with the shell.
 */

/** Marker printed by the frontend hook; matched by DevToolsDock. */
export const INSPECT_MARK = '[larto] inspect:'
export const NETWORK_READY = '[larto] network ready'

// Supply a default for the first preferences read only. Never persist it:
// the user's explicit DevTools language takes priority even after a restart.
export function defaultLanguageScript(language: 'zh' | 'en-US'): string {
  return `(() => {
    const host = globalThis.InspectorFrontendHost
    if (typeof host?.getPreferences !== 'function') return
    const original = host.getPreferences
    host.getPreferences = function(callback) {
      host.getPreferences = original
      return original.call(this, prefs => {
        if (!Object.hasOwn(prefs, 'language')) prefs.language = JSON.stringify(${JSON.stringify(language)})
        callback(prefs)
      })
    }
  })()`
}

// The embedded frontend sees the new media query value but doesn't receive
// its change event. Let Chromium re-read the query and its own ui-theme.
export const REFRESH_THEME_JS = `(async () => {
  const { ThemeSupport } = await import('./ui/legacy/theme_support/theme_support.js')
  ThemeSupport.instance().fetchColorsAndApplyHostTheme()
})()`

// Match Chromium's ScreenCaptureModel. Otherwise the viewport resize badge
// and element highlights can be baked into individual screenshot tiles.
export function captureOverlayScript(mute: boolean): string {
  return `(async () => {
    const SDK = await import('./core/sdk/sdk.js')
    const targets = SDK.TargetManager.TargetManager.instance()
    await SDK.OverlayModel.OverlayModel.${mute ? 'muteHighlight' : 'unmuteHighlight'}(targets)
  })()`
}

// A pinned inspector stays attached when the pane closes. End element
// selection through the frontend so both the overlay and its button reset.
export const STOP_INSPECT_JS = `(async () => {
  const UI = await import('./ui/legacy/legacy.js')
  const action = UI.ActionRegistry.ActionRegistry.instance().getAction('elements.toggle-element-search')
  if (action?.toggled()) await action.execute()
})()`

/**
 * Wraps `InspectorFrontendHost.sendMessageToBackend` so we learn when the user enters or leaves
 * "select an element" mode (`Overlay.setInspectMode`). There is no frontend API for this and the
 * frontend has no preload, so a tagged console message is the channel back to the main process.
 */
export const INSPECT_HOOK_JS = `(() => {
  const host = globalThis.InspectorFrontendHost;
  if (typeof host?.sendMessageToBackend !== 'function' ||
      host.sendMessageToBackend === globalThis.__lartoInspectHook) return;
  const send = host.sendMessageToBackend;
  let networkReady = false;
  host.sendMessageToBackend = function (message) {
    const result = send.call(this, message);
    try {
      const { method, params } = JSON.parse(message);
      if (method === 'Overlay.setInspectMode')
        console.info(${JSON.stringify(INSPECT_MARK)} + (params && params.mode !== 'none' ? 'on' : 'off'));
      if (!networkReady && method === 'Network.overrideNetworkState') {
        networkReady = true;
        console.info(${JSON.stringify(NETWORK_READY)});
      }
    } catch {}
    return result;
  };
  globalThis.__lartoInspectHook = host.sendMessageToBackend;
})();`

/**
 * Dark-theme overrides so the docked DevTools uses the shell's palette (app.css dark tokens:
 * window #1e1e1e, panel #252526, toolbar #303030) instead of Chromium's neutral greys.
 * Only surface/divider tokens are remapped; syntax and semantic colours stay stock.
 * Light theme is left untouched (Chromium's white already matches the shell).
 */
export const THEME_CSS = `
:root.theme-with-dark-background {
  --sys-color-cdt-base-container: #1e1e1e !important;
  --sys-color-base-container: #1e1e1e !important;
  --sys-color-omnibox-container: #1e1e1e !important;
  --sys-color-surface: #1e1e1e !important;
  --sys-color-inverse-on-surface: #1e1e1e !important;
  --sys-color-cdt-base: #252526 !important;
  --sys-color-base: #252526 !important;
  --sys-color-base-container-elevated: #252526 !important;
  --sys-color-surface1: #303030 !important;
  --sys-color-surface2: #252526 !important;
  --sys-color-surface3: #363636 !important;
  --sys-color-surface4: #363636 !important;
  --sys-color-surface5: #363636 !important;
  --sys-color-neutral-container: #303030 !important;
  --sys-color-header-container: #303030 !important;
  --sys-color-surface-variant: #393939 !important;
  --sys-color-divider: rgba(255, 255, 255, 0.08) !important;
  --sys-color-divider-on-tonal-container: rgba(255, 255, 255, 0.08) !important;
  --sys-color-on-base-divider: rgba(255, 255, 255, 0.08) !important;
  --sys-color-divider-prominent: rgba(255, 255, 255, 0.18) !important;
  --sys-color-neutral-outline: #484848 !important;
  --sys-color-state-hover-dim-blend-protection: rgba(30, 30, 30, 0.1) !important;
  --sys-color-state-hover-bright-blend-protection: rgba(30, 30, 30, 0.16) !important;
  --color-background: #1e1e1e !important;
  --color-background-opacity-50: rgba(30, 30, 30, 0.5) !important;
  --color-background-opacity-80: rgba(30, 30, 30, 0.8) !important;
  --color-background-elevation-1: #252526 !important;
  --color-background-elevation-2: #303030 !important;
  --color-background-elevation-dark-only: #252526 !important;
}
`
