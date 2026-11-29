// PROTOTYPE (#134), never merged: Peeks a Solace Queue with the queue browser and shows the broker is unchanged.
// node scripts/prototype/solace-peek.mjs /tmp/user-solclient orders.in [selector]
import { connect, disconnect, loadSolclient } from './solclient-load.mjs'
const [dir, queue = 'orders.in', selector] = process.argv.slice(2)
const { solace, summary } = loadSolclient(dir)
console.log('loaded:', summary)
const M = 'http://127.0.0.1:8080/SEMP/v2/monitor/msgVpns/default'
const semp = async (path) => (await fetch(M + path, { headers: { authorization: 'Basic ' + btoa('admin:admin') } })).json()
async function snapshot() {
  const q = (await semp(`/queues/${encodeURIComponent(queue)}?select=spooledMsgCount,msgSpoolUsage,redeliveredMsgCount,txUnackedMsgCount,deletedMsgCount,highestAckedMsgId,lowestMsgId,highestMsgId`)).data
  const msgs = (await semp(`/queues/${encodeURIComponent(queue)}/msgs?count=100&select=msgId,redeliveryCount,undelivered`)).data
  const clients = (await semp(`/clients?select=clientName,clientUsername&count=100`)).data.map((c) => `${c.clientUsername}:${c.clientName}`)
  const txFlows = (await semp(`/queues/${encodeURIComponent(queue)}/txFlows?count=100`)).data?.length ?? 'n/a'
  const queues = (await semp(`/queues?count=100&select=queueName`)).data.length
  return { queue: q, msgs: msgs.map((m) => `${m.msgId}:r${m.redeliveryCount}:${m.undelivered ? 'u' : 'd'}`).join(' '), clients, txFlows, queueCount: queues }
}
const before = await snapshot()
console.log('BEFORE', JSON.stringify(before))
const session = await connect(solace, { user: 'reader', password: 'reader-pass' })
const during = await snapshot()
const got = []
await new Promise((resolve, reject) => {
  const browser = session.createQueueBrowser({ queueDescriptor: { name: queue, type: solace.QueueType.QUEUE }, windowSize: 3, ...(selector && { selector }) })
  let idle
  const done = () => { clearTimeout(idle); idle = setTimeout(() => { browser.disconnect(); resolve() }, 800) }
  browser.on(solace.QueueBrowserEventName.UP, async () => { console.log('browser UP; during (bound):', JSON.stringify(await snapshot())); done() })
  browser.on(solace.QueueBrowserEventName.CONNECT_FAILED_ERROR, (e) => reject(new Error(`browser: ${e.message ?? e.infoStr} ${e.subcode ?? ''}`)))
  browser.on(solace.QueueBrowserEventName.MESSAGE, (m) => {
    let deliveryCount
    try { deliveryCount = m.getDeliveryCount() } catch (e) { deliveryCount = `n/a (${e.message.slice(0, 60)})` }
    const sdt = m.getSdtContainer()
    const bin = m.getBinaryAttachment()
    got.push({
      rgmid: m.getReplicationGroupMessageId()?.toString(),
      guaranteedId: String(m.getGuaranteedMessageId()),
      appMsgId: m.getApplicationMessageId(), correlationId: m.getCorrelationId(), type: solace.MessageType.describe?.(m.getType()) ?? m.getType(),
      text: sdt ? sdt.getValue() : null, binaryLength: bin?.length ?? 0, httpContentType: m.getHttpContentType(),
      redelivered: m.isRedelivered(), deliveryCount, priority: m.getPriority(), ttl: m.getTimeToLive(), expiration: m.getGMExpiration?.(),
      senderTimestamp: m.getSenderTimestamp(), rcvTimestamp: m.getReceiverTimestamp(), replyTo: m.getReplyTo()?.getName(),
      destination: m.getDestination()?.getName(),
      userProps: m.getUserPropertyMap() ? Object.fromEntries(m.getUserPropertyMap().getKeys().map((k) => [k, m.getUserPropertyMap().getField(k).getValue()])) : {}
    })
    done()
  })
  browser.connect()
})
for (const m of got) console.log('MSG', JSON.stringify(m))
console.log(`browsed ${got.length}`)
await disconnect(solace, session)
await new Promise((r) => setTimeout(r, 500))
const after = await snapshot()
console.log('AFTER ', JSON.stringify(after))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
console.log('UNCHANGED (queue counters, msgs, clients, queue count):', same(before, after))
