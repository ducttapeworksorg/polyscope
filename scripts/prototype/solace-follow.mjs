// PROTOTYPE (#134), never merged: Follows Topic Subscriptions with direct subscriptions, and shows nothing's left.
import { connect, disconnect, loadSolclient } from './solclient-load.mjs'
const { solace } = loadSolclient(process.argv[2])
const M = 'http://127.0.0.1:8080/SEMP/v2/monitor/msgVpns/default'
const semp = async (path) => (await fetch(M + path, { headers: { authorization: 'Basic ' + btoa('admin:admin') } })).json()
async function snapshot() {
  const clients = (await semp('/clients?count=100&select=clientName,clientUsername')).data
  const subs = {}
  for (const c of clients) subs[`${c.clientUsername}`] = ((await semp(`/clients/${encodeURIComponent(c.clientName)}/subscriptions?count=100`)).data ?? []).map((s) => s.subscriptionTopic)
  const queues = (await semp('/queues?count=100&select=queueName,durable')).data.map((q) => `${q.queueName}${q.durable ? '' : '(temp)'}`)
  const topicEndpoints = (await semp('/topicEndpoints?count=100&select=topicEndpointName')).data?.length ?? 0
  return { clients: clients.map((c) => c.clientUsername), subs, queues: queues.length, nonDurable: queues.filter((q) => q.endsWith('(temp)')), topicEndpoints }
}
console.log('BEFORE', JSON.stringify(await snapshot()))
const reader = await connect(solace, { user: 'reader', password: 'reader-pass' })
const caught = []
reader.on(solace.SessionEventCode.MESSAGE, (m) => caught.push(`${m.getDestination().getName()} ${m.getDeliveryMode() === solace.MessageDeliveryModeType.DIRECT ? 'direct' : 'guaranteed'} ${m.getSdtContainer()?.getValue() ?? m.getBinaryAttachment()}`))
const subscribe = (topic) => new Promise((resolve, reject) => {
  const ok = (e) => { if (e.correlationKey === topic) resolve() }
  reader.on(solace.SessionEventCode.SUBSCRIPTION_OK, ok)
  reader.on(solace.SessionEventCode.SUBSCRIPTION_ERROR, (e) => reject(new Error(e.infoStr)))
  reader.subscribe(solace.SolclientFactory.createTopicDestination(topic), true, topic, 5000)
})
await subscribe('shop/orders/>')
await subscribe('shop/*/failed')
console.log('DURING', JSON.stringify(await snapshot()))
const app = await connect(solace, { user: 'app', password: 'app-pass' })
const pub = (topic, text, persistent) => { const m = solace.SolclientFactory.createMessage(); m.setDestination(solace.SolclientFactory.createTopicDestination(topic)); m.setDeliveryMode(persistent ? solace.MessageDeliveryModeType.PERSISTENT : solace.MessageDeliveryModeType.DIRECT); m.setSdtContainer(solace.SDTField.create(solace.SDTFieldType.STRING, text)); app.send(m) }
// orders.in subscribes to shop/orders/>, so both shop/orders Messages below are also spooled there (a direct one is
// promoted): that's why orders.in holds 9 Messages after this script, not the 7 solace-publish.mjs put.
pub('shop/orders/eu/new', 'one', false)
pub('shop/payments/failed', 'two', false)
pub('shop/payments/ok', 'not matched', false)
pub('shop/orders/us/cancelled', 'three (published persistent)', true)
await new Promise((r) => setTimeout(r, 1000))
console.log('CAUGHT', caught)
await disconnect(solace, app)
await disconnect(solace, reader)
await new Promise((r) => setTimeout(r, 500))
console.log('AFTER ', JSON.stringify(await snapshot()))
