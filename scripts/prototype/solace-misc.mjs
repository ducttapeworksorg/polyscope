// PROTOTYPE (#134), never merged: depth semantics, permission refusal, and selector re-reads, on the local broker.
import { connect, disconnect, loadSolclient } from './solclient-load.mjs'
const { solace } = loadSolclient(process.argv[2])
const M = 'http://127.0.0.1:8080/SEMP/v2/monitor/msgVpns/default'
const semp = async (path) => (await fetch(M + path, { headers: { authorization: 'Basic ' + btoa('admin:admin') } })).json()
const depth = async (q) => { const d = (await semp(`/queues/${q}?select=spooledMsgCount,msgSpoolUsage`)).data; const n = (await semp(`/queues/${q}/msgs?count=1000&select=msgId`)).data.length; return `${q}: spooledMsgCount=${d.spooledMsgCount} msgSpoolUsage=${d.msgSpoolUsage} msgs listed=${n}` }

// 1. Is spooledMsgCount the current depth? The app consumes and acks one Message of payments.in.
console.log('before consume', await depth('payments.in'))
const app = await connect(solace, { user: 'app', password: 'app-pass' })
await new Promise((resolve) => {
  const c = app.createMessageConsumer({ queueDescriptor: { name: 'payments.in', type: solace.QueueType.QUEUE }, acknowledgeMode: solace.MessageConsumerAcknowledgeMode.CLIENT })
  c.on(solace.MessageConsumerEventName.MESSAGE, (m) => { m.acknowledge(); c.disconnect(); setTimeout(resolve, 500) })
  c.connect()
})
console.log('after app consumed 1', await depth('payments.in'))
await disconnect(solace, app)

// 2. A consuming flow as the read-only client username.
const reader = await connect(solace, { user: 'reader', password: 'reader-pass' })
await new Promise((resolve) => {
  const c = reader.createMessageConsumer({ queueDescriptor: { name: 'orders.in', type: solace.QueueType.QUEUE }, acknowledgeMode: solace.MessageConsumerAcknowledgeMode.CLIENT })
  c.on(solace.MessageConsumerEventName.UP, () => { console.log('reader consumer: UP (permission NOT enforced!)'); c.disconnect(); resolve() })
  c.on(solace.MessageConsumerEventName.CONNECT_FAILED_ERROR, (e) => { console.log('reader consumer refused:', e.message, e.reason ?? ''); resolve() })
  c.connect()
})
// And browsing a no-access Queue.
await new Promise((resolve) => {
  const b = reader.createQueueBrowser({ queueDescriptor: { name: 'secret.q', type: solace.QueueType.QUEUE } })
  b.on(solace.QueueBrowserEventName.UP, () => { console.log('secret.q browse: UP'); b.disconnect(); resolve() })
  b.on(solace.QueueBrowserEventName.CONNECT_FAILED_ERROR, (e) => { console.log('secret.q browse refused:', e.message); resolve() })
  b.connect()
})
// And a Queue that doesn't exist.
await new Promise((resolve) => {
  const b = reader.createQueueBrowser({ queueDescriptor: { name: 'no.such.q', type: solace.QueueType.QUEUE } })
  b.on(solace.QueueBrowserEventName.UP, () => { console.log('no.such.q: UP'); b.disconnect(); resolve() })
  b.on(solace.QueueBrowserEventName.CONNECT_FAILED_ERROR, (e) => { console.log('no.such.q refused:', e.message); resolve() })
  b.connect()
})

// 3. Reading one Message again: a browser with a selector.
for (const selector of ["JMSCorrelationID = 'corr-2'", "JMSMessageID = 'app-3'", "tenant = 'eu-shop'"]) {
  const got = await new Promise((resolve) => {
    const out = []
    const b = reader.createQueueBrowser({ queueDescriptor: { name: 'orders.in', type: solace.QueueType.QUEUE }, selector })
    let t
    b.on(solace.QueueBrowserEventName.UP, () => { t = setTimeout(() => { b.disconnect(); resolve(out) }, 800) })
    b.on(solace.QueueBrowserEventName.MESSAGE, (m) => out.push(m.getGuaranteedMessageId().toString()))
    b.on(solace.QueueBrowserEventName.CONNECT_FAILED_ERROR, (e) => resolve(`refused: ${e.message}`))
    b.connect()
  })
  console.log(`selector ${selector} ->`, got)
}
await disconnect(solace, reader)
console.log('orders.in now', await depth('orders.in'))
