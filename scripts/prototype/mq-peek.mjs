// PROTOTYPE (#134), never merged: what mqweb gives a read-only admin (ro: MQWebAdminRO) and a messaging user (app:
// MQWebUser, with only BROWSE, INQ and DSP on ORDERS.**), and that browsing leaves the queue manager unchanged.
// NODE_TLS_REJECT_UNAUTHORIZED=0 node scripts/prototype/mq-peek.mjs   (the dev image's self-signed certificate)
const B = 'https://127.0.0.1:9443/ibmmq/rest'
const auth = (u) => ({ authorization: 'Basic ' + btoa(`${u}:passw0rd`) })
async function call(user, method, path, body) {
  const res = await fetch(B + path, { method, headers: { ...auth(user), ...(body && { 'content-type': 'application/json', 'ibm-mq-rest-csrf-token': 'x' }) }, ...(body && { body: JSON.stringify(body) }) })
  const text = await res.text()
  let json; try { json = JSON.parse(text) } catch { json = null }
  return { status: res.status, headers: Object.fromEntries([...res.headers].filter(([k]) => k.startsWith('ibm-') || k === 'content-type' || k === 'content-length')), json, text }
}
const short = (r) => `${r.status} ${r.json?.error?.[0] ? `${r.json.error[0].msgId} ${r.json.error[0].message.slice(0, 140)}` : ''}`
const mqsc = (user, command, qualifier, name, responseParameters) => call(user, 'POST', '/v3/admin/action/qmgr/QM1/mqsc', { type: 'runCommandJSON', command, qualifier, name, responseParameters })

console.log('== roles')
for (const user of ['ro', 'app']) {
  const list = await call(user, 'GET', '/v1/admin/qmgr/QM1/queue?type=local&status=status.currentDepth&name=ORDERS.*')
  console.log(user, 'v1 GET queue list:', short(list), list.json?.queue?.map((q) => `${q.name}=${q.status?.currentDepth}`).join(' ') ?? '')
  const d = await mqsc(user, 'display', 'qmgr', undefined, ['deadq'])
  console.log(user, 'v3 mqsc display qmgr deadq:', short(d), JSON.stringify(d.json?.commandResponse?.[0]?.parameters ?? ''))
  const qs = await mqsc(user, 'display', 'qstatus', 'ORDERS.*', ['curdepth'])
  console.log(user, 'v3 mqsc display qstatus:', short(qs), qs.json?.commandResponse?.map((c) => `${c.parameters.queue}=${c.parameters.curdepth}`).join(' ') ?? '')
  const alt = await mqsc(user, 'alter', 'qlocal', 'ORDERS.BACKOUT', ['descr'].length ? undefined : undefined)
  console.log(user, 'v3 mqsc ALTER (must be refused):', short(alt))
  const ml = await call(user, 'GET', '/v3/messaging/qmgr/QM1/queue/ORDERS.IN/messagelist')
  console.log(user, 'v3 messagelist ORDERS.IN:', short(ml))
}

const depth = async () => (await mqsc('ro', 'display', 'qstatus', 'ORDERS.IN', ['curdepth', 'ipprocs', 'opprocs', 'msgage', 'lgetdate', 'lgettime'])).json.commandResponse[0].parameters
console.log('\n== Peek-only on ORDERS.IN')
const before = await depth()
console.log('BEFORE qstatus', JSON.stringify(before))
const list = await call('app', 'GET', '/v3/messaging/qmgr/QM1/queue/ORDERS.IN/messagelist')
console.log('messagelist', list.status, JSON.stringify(list.json, null, 1).slice(0, 1800))
const backouts = []
for (const m of list.json?.messages ?? []) {
  const one = await call('app', 'GET', `/v3/messaging/qmgr/QM1/queue/ORDERS.IN/message?messageId=${m.messageId}`)
  backouts.push(one.headers['ibm-mq-md-backoutcount'] ?? one.headers['ibm-mq-md-backoutCount'])
  console.log(`browse ${m.messageId} (${m.format ?? m.type ?? ''}) ->`, one.status, JSON.stringify(one.headers), JSON.stringify(one.text.slice(0, 200)))
}
// Browse again: the backout counts must still be what they were.
const again = []
for (const m of list.json?.messages ?? []) again.push((await call('app', 'GET', `/v3/messaging/qmgr/QM1/queue/ORDERS.IN/message?messageId=${m.messageId}`)).headers['ibm-mq-md-backoutcount'])
const after = await depth()
console.log('AFTER  qstatus', JSON.stringify(after))
console.log('backout counts first browse', backouts.join(','), ' second browse', again.join(','))
console.log('depth unchanged:', before.curdepth === after.curdepth, ' lget unchanged:', before.lgetdate === after.lgetdate && before.lgettime === after.lgettime)

console.log('\n== Dead-letter Queue (MQDEAD)')
const dl = await call('app', 'GET', '/v3/messaging/qmgr/QM1/queue/DEV.DEAD.LETTER.QUEUE/messagelist')
console.log('messagelist', dl.status, JSON.stringify(dl.json))
for (const m of dl.json?.messages ?? []) { const one = await call('app', 'GET', `/v3/messaging/qmgr/QM1/queue/DEV.DEAD.LETTER.QUEUE/message?messageId=${m.messageId}`); console.log('browse ->', one.status, JSON.stringify(one.headers), one.text.slice(0, 300)) }

console.log('\n== queues that cannot be browsed')
for (const q of ['ORDERS.NOGET', 'ORDERS.REMOTE', 'ORDERS.ALIAS', 'ORDERS.MODEL', 'NO.SUCH.Q', 'DEV.QUEUE.1', 'SYSTEM.ADMIN.COMMAND.QUEUE']) {
  const r = await call('app', 'GET', `/v3/messaging/qmgr/QM1/queue/${q}/messagelist`)
  console.log(q, '->', short(r), r.json?.messages ? `${r.json.messages.length} messages` : '')
}
