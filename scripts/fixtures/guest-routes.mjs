import assert from 'node:assert/strict'

export async function verifyGuestRoutes(page, before) {
  // Read the callback sequence from the page itself. Dispatch sync and hit
  // in the same stack, then replace the rules before any callback can run.
  // Each call must keep the response chosen at invocation time.
  const result = await page(`(async () => {
    const order = []
    const auth = ['config','requestAuthCode','requestAccess']
    const call = (name,args={}) => new Promise(resolve=>
      WebViewJavascriptBridge.callHandler(name,args,r=>{ order.push(r.errMsg); resolve(r) }))
    try {
      const reserved = auth.map(apiName=>({apiName,origin:location.origin,response:{status:'fail'}}))
      const rule = (marker,status='success') => ({
        apiName:'getNetworkType', response:{status,data:[{json:{marker}}]}
      })
      const sync = call('$syncMockList',{mockList:[...reserved,rule('original','fail')]})
      const matched = call('getNetworkType',{probe:'match'})
      const replace = call('$mockListUpdated',{mockList:[
        ...reserved,
        {...rule('other'),origin:'https://mock.invalid'},
        {...rule('malformed'),origin:'*'},
        {...rule('disabled'),enable:false},
        {...rule('filtered'),origin:location.origin,paramRules:[{name:'probe',regExp:'^match$'}]},
        rule('default')
      ]})
      const filtered = call('getNetworkType',{probe:'match'})
      const missed = call('getNetworkType',{probe:'miss'})
      const tick = new Promise(resolve=>setTimeout(()=>{order.push('timer');resolve()},0))
      order.push('returned')
      await Promise.resolve()
      order.push('microtask')
      const [,first,,second,third] = await Promise.all([sync,matched,replace,filtered,missed,tick])
      const sequence = order.slice()
      const replies = await Promise.all(auth.map(m=>call(m)))
      // The legacy menu sends an unnamed call first. It must not hit a
      // saved rule for the literal string "undefined".
      await call('$mockListUpdated',{mockList:[{...rule('literal'),apiName:'undefined'}]})
      const unnamed = call(undefined)
      const literal = call('undefined')
      const asyncReply = order.at(-1)==='$mockListUpdated:ok'
      const [invalid, named] = await Promise.all([unnamed,literal])
      return { sequence, asyncReply, unnamed:invalid.errorCode, literal:named.marker, markers:[first.marker,second.marker,third.marker], codes: replies.map(r=>r.errorCode) }
    } finally {
      await call('$syncMockList',{mockList:${JSON.stringify(before)}})
    }
  })()`)
  assert.deepEqual(result, {
    asyncReply: true,
    unnamed: 1001,
    literal: 'literal',
    sequence: [
      'returned',
      'microtask',
      '$syncMockList:ok',
      'getNetworkType:fail',
      '$mockListUpdated:ok',
      'getNetworkType:ok',
      'getNetworkType:ok',
      'timer'
    ],
    markers: ['original', 'filtered', 'default'],
    codes: [99991691, 99991691, 99991691]
  })
}
