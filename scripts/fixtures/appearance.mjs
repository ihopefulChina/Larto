import assert from 'node:assert/strict'
import { verifyDevToolsWindow } from './devtools-window.mjs'

// This is the existing iPhone document, with a page-local $syncMockList that
// overrides the saved failure rule. A reload or mock reset would lose it.
export async function verifyAppearance({ guest, page, shell, until }) {
  const set = (patch) => shell(`window.larto.invoke('settings:set',${JSON.stringify(patch)})`)
  const initial = await shell("window.larto.invoke('settings:get')")
  const inspect = (code) => guest.devToolsWebContents.executeJavaScript(code)
  const close = async () => {
    const previous = guest.devToolsWebContents
    await set({ showDevTools: false })
    await until(() => previous.isDestroyed(), 'inspector closed')
  }
  const open = async (title) => {
    // A native dock may exist well before the inspector UI loads. Only the
    // cold frontend gets the longer allowance, not the translated tab check.
    let opened = false
    const onOpen = () => {
      opened = true
    }
    guest.once('devtools-opened', onOpen)
    try {
      await set({ showDevTools: true })
      await until(() => opened, 'load inspector before checking ' + title, 90_000)
    } finally {
      guest.off('devtools-opened', onOpen)
    }
    await until(async () => {
      const contents = guest.devToolsWebContents
      if (!contents?.getURL().startsWith('devtools://') || contents.isLoading()) return false
      return inspect(`(async()=>{
        const UI=await import('./ui/legacy/legacy.js')
        return UI.InspectorView.InspectorView.instance().tabbedPane?.tabs?.some(t=>t.title===${JSON.stringify(title)})
      })()`).catch(() => false)
    }, 'inspector tab ' + title)
  }
  const verifyLanguage = async (language) => {
    const tag = language.replace('-', '_')
    await until(() => page(`navigator.userAgent.includes('LarkLocale/${tag}')`), 'device UA')
    await until(() => shell(`document.documentElement.lang==='${language}'`), 'shell language')
    const [headers, locale, langs, modern, legacy, app, ...auth] = await page(`(async()=>{
      const call=name=>new Promise(resolve=>WebViewJavascriptBridge.callHandler(name,{},resolve))
      return Promise.all([
        fetch('/language').then(r=>r.json()), Intl.DateTimeFormat().resolvedOptions().locale,
        navigator.languages, call('getSystemInfo'), call('device.base.getSystemInfo'),
        call('biz.util.getAppLanguage'), call('config'), call('requestAuthCode'), call('requestAccess')
      ])
    })()`)
    assert.equal(headers[0], language + ',' + language.slice(0, 2) + ';q=0.9')
    assert.ok(headers[1].includes('LarkLocale/' + tag))
    assert.equal(locale, language)
    assert.deepEqual(langs, [language, language.slice(0, 2)])
    assert.equal(await page('navigator.language'), language)
    assert.equal(modern.language, tag)
    assert.equal(legacy.language, language)
    assert.equal(app.code, language)
    assert.deepEqual(
      auth.map((r) => r.errorCode),
      [99991691, 99991691, 99991691]
    )
    assert.equal(
      await page(
        "new Promise(r=>WebViewJavascriptBridge.callHandler('getNetworkType',{},v=>r(v.networkType)))"
      ),
      'fixture'
    )
  }

  // Attempt to replace authentication on this same page. Only the regular
  // API may be mocked, both before and after a language or theme switch.
  assert.deepEqual(
    await page(`(async()=>{
    const order=[]
    const call=(method,args)=>new Promise(resolve=>WebViewJavascriptBridge.callHandler(method,args,r=>{
      order.push(r.errMsg)
      resolve()
    }))
    const sync=call('$syncMockList',{mockList:[
      ...['config','requestAuthCode','requestAccess'].map(apiName=>({apiName,response:{status:'fail'}})),
      {apiName:'getNetworkType',response:{data:[{json:{networkType:'fixture'}}]}}
    ]})
    const hit=call('getNetworkType',{})
    const timer=new Promise(resolve=>setTimeout(()=>{order.push('timer');resolve()},0))
    order.push('returned')
    await Promise.resolve()
    order.push('microtask')
    await Promise.all([sync,hit,timer])
    return order
  })()`),
    ['returned', 'microtask', '$syncMockList:ok', 'getNetworkType:ok', 'timer']
  )
  await verifyLanguage('en-US')
  await set({ language: 'zh-CN' })
  await open('控制台')
  await verifyLanguage('zh-CN')
  assert.equal(
    await inspect('new Promise(r=>InspectorFrontendHost.getPreferences(p=>r(p.language??null)))'),
    null
  )
  const original = guest.devToolsWebContents
  await inspect(`(async()=>{
    const UI=await import('./ui/legacy/legacy.js')
    await UI.ViewManager.ViewManager.instance().showView('console')
  })()`)
  const prompt = (expr) =>
    inspect(`(async()=>{
    const panel=await import('./panels/console/console.js')
    const prompt=panel.ConsoleView.ConsoleView.instance().prompt
    return ${expr}
  })()`)
  await until(() => prompt('!!prompt.editor'), 'console editor')
  await prompt("(prompt.editor.dispatch({changes:{from:0,insert:'navigator.language'}}),true)")
  await verifyDevToolsWindow({ guest, page, shell, until, inspect, prompt, verifyLanguage })
  const checkTheme = async (dark, inspectorDark = dark) => {
    await until(
      () => page(`matchMedia('(prefers-color-scheme: dark)').matches===${dark}`),
      'simulator appearance'
    )
    await until(
      () => shell(`document.documentElement.dataset.theme==='${dark ? 'dark' : 'light'}'`),
      'shell appearance'
    )
    await until(
      () =>
        inspect(
          `document.documentElement.classList.contains('theme-with-dark-background')===${inspectorDark}`
        ),
      'inspector appearance'
    )
    assert.equal(guest.devToolsWebContents, original)
    assert.equal(await prompt('prompt.text()'), 'navigator.language')
  }
  await set({ theme: 'dark', language: 'en-US' })
  await checkTheme(true)
  await verifyLanguage('en-US')
  const inspectorTheme = (value) =>
    inspect(`(async()=>{
    const Common=await import('./core/common/common.js')
    Common.Settings.Settings.instance().moduleSetting('ui-theme').set('${value}')
  })()`)
  await inspectorTheme('dark')
  await set({ theme: 'light' })
  await checkTheme(false, true)
  await inspectorTheme('systemPreferred')
  await checkTheme(false)
  await set({ theme: 'dark' })
  await checkTheme(true)
  await set({ theme: 'light' })
  await checkTheme(false)

  await close()
  await open('Console')
  await verifyLanguage('en-US')
  await inspect("InspectorFrontendHost.setPreference('language',JSON.stringify('en-US'));void 0")
  await close()
  await set({ language: 'zh-CN' })
  await open('Console')
  await verifyLanguage('zh-CN')
  await inspect("InspectorFrontendHost.removePreference('language');void 0")
  await close()
  await set({ language: 'system' })
  const native = await shell('[navigator.language, Intl.DateTimeFormat().resolvedOptions().locale]')
  assert.deepEqual(
    await page('[navigator.language,Intl.DateTimeFormat().resolvedOptions().locale]'),
    native
  )
  await set({ language: initial.language, theme: initial.theme })
  await verifyLanguage(initial.language)
  await page("callBridge('$syncMockList',{mockList:[]})")
  console.log('appearance-verified')
}
