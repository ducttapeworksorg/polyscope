// PROTOTYPE (#134), never merged: puts seed Messages on the local Solace broker's Queues, as the app user.
// node scripts/prototype/solace-publish.mjs /tmp/user-solclient
import { connect, disconnect, loadSolclient } from './solclient-load.mjs'
const { solace } = loadSolclient(process.argv[2])
const session = await connect(solace, { user: 'app', password: 'app-pass' })
let acked = 0
const total = []
session.on(solace.SessionEventCode.ACKNOWLEDGED_MESSAGE, () => acked++)
session.on(solace.SessionEventCode.REJECTED_MESSAGE_ERROR, (e) => console.error('rejected', e.infoStr))
function put(queue, body, { binary = false, props = {}, correlationId, topic } = {}) {
  const m = solace.SolclientFactory.createMessage()
  m.setDestination(topic ? solace.SolclientFactory.createTopicDestination(topic) : solace.SolclientFactory.createDurableQueueDestination(queue))
  m.setDeliveryMode(solace.MessageDeliveryModeType.PERSISTENT)
  if (binary) m.setBinaryAttachment(body)
  else m.setSdtContainer(solace.SDTField.create(solace.SDTFieldType.STRING, body)) // a "text message", as JMS TextMessage
  if (correlationId) m.setCorrelationId(correlationId)
  m.setApplicationMessageId(`app-${total.length + 1}`)
  const map = new solace.SDTMapContainer()
  for (const [k, v] of Object.entries(props)) map.addField(k, solace.SDTField.create(solace.SDTFieldType.STRING, v))
  m.setUserPropertyMap(map)
  session.send(m)
  total.push(queue ?? topic)
}
for (let n = 0; n < 5; n++) put('orders.in', JSON.stringify({ orderId: `ORD-${1000 + n}`, qty: n + 1 }), { props: { tenant: 'eu-shop' }, correlationId: `corr-${n}` })
put('orders.in', new Uint8Array([0, 1, 2, 3, 0xff, 0xfe, 0x10, 0x20]).buffer.constructor === ArrayBuffer ? '\u0000\u0001\u0002\u0003ÿþ' : '', { binary: true })
put(null, '<order id="ORD-2000"/>', { topic: 'shop/orders/eu/new' }) // reaches orders.in through its subscription
for (let n = 0; n < 3; n++) put('payments.in', JSON.stringify({ payment: n }))
put('#DEAD_MSG_QUEUE', 'dead one')
put('orders.dmq', JSON.stringify({ orderId: 'ORD-999', reason: 'poison' }))
await new Promise((r) => setTimeout(r, 1500))
console.log(`sent ${total.length}, acknowledged ${acked}`)
await disconnect(solace, session)
