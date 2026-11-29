## Prototype findings (#134)

The prototype is on the scratch branch **`prototype/message-sources`**, off `feat/message-sources`. It's never to be merged. Its code is in `src/renderer/src/prototype/`, `src/main/core/prototype-solclient.ts` and `scripts/prototype/` (`brokers.sh` starts the brokers, and the `*-seed*` scripts seed them).

It ran against `solace/solace-pubsub-standard:latest` (**10.26.0.9280**), `icr.io/ibm-messaging/mq:latest` (**10.0.1.0**, queue manager `QM1`), and `solclientjs` **10.18.3**. That copy of `solclientjs` was installed with `npm i solclientjs` in `/tmp/user-solclient`, outside the repo.

### 1. Do the Message list and Message tab feel like Polyscope? **Yes, with changes.**

Both were built roughly, fed by 1,284 hard-coded Messages. They sit in the right Pane beside a followed Docker log in the left Pane. Because they reuse the log toolbar's controls, the read-only editor, the tab strip with its Environment colour, and the status bar, they read as part of the app, not a bolt-on. Images (they show once the branch is pushed):

| Message list | Message tab, raw | Pretty-printed |
|---|---|---|
| ![list](https://github.com/ducttapeworksorg/polyscope/blob/prototype/message-sources/docs/prototype/message-list.png?raw=true) | ![raw](https://github.com/ducttapeworksorg/polyscope/blob/prototype/message-sources/docs/prototype/message-tab-raw.png?raw=true) | ![pretty](https://github.com/ducttapeworksorg/polyscope/blob/prototype/message-sources/docs/prototype/message-tab-pretty.png?raw=true) |
| **XML, pretty-printed** | **Binary, as hex** | **After Load more** |
| ![xml](https://github.com/ducttapeworksorg/polyscope/blob/prototype/message-sources/docs/prototype/message-tab-xml-pretty.png?raw=true) | ![hex](https://github.com/ducttapeworksorg/polyscope/blob/prototype/message-sources/docs/prototype/message-tab-hex.png?raw=true) | ![more](https://github.com/ducttapeworksorg/polyscope/blob/prototype/message-sources/docs/prototype/message-list-load-more.png?raw=true) |

What works: a toolbar line saying "1,284 on the Queue · showing the oldest 100 · Peeked at …", with Load more and Refresh. A monospace grid (#, ID, time, size, payload preview), with binary previews shown as faint hex. A collapsible properties panel, about 200 px, laid out as a two-column grid that still fits half a Pane, with user properties under their own heading. Below it, the payload in the editor with Save a copy…, Pretty-print and Wrap in the toolbar. And a status bar that says Queue · Message · size · content type.

What should change:
- **Times must follow the app's local/UTC choice.** The prototype showed UTC put times beside a log in local time, and they don't line up. Correlating the two is the point of opening them side by side.
- **Show the end of an MQ Message ID, not its start.** Every MQ ID on a queue manager starts with the same 16 bytes (`414D5120514D3120…`, "AMQ QM1"). The list column and the tab title need the last 8–16 hex digits, with the full ID in the tooltip and the properties panel.
- **Raw one-line JSON is hard to read.** Raw by default is right (#130), but you will press Pretty-print on nearly every tab. Should the toggle remember its last state for the session? (Question 5 below.)
- A Message Source needs its own status bar path and its own Queue and Message tab icons. The prototype borrowed Docker's.
- On MQ, the list's columns can't be what #125 story 30 says (see 2c).

### 2. Is mqweb really Peek-only? **Yes, but it gives much less than #125 assumes.**

**a. Peek-only.** User `app` has only `MQWebUser`, plus OAM `BROWSE,DSP,INQ` on `ORDERS.**`. It has **no GET authority**. Before: `DISPLAY QSTATUS('ORDERS.IN')` gave `curdepth 5`, `lgetdate ""`, `lgettime ""`, and `dmpmqmsg -i` showed `BOC 0` on all 5 Messages. Then: `GET /v3/messaging/qmgr/QM1/queue/ORDERS.IN/messagelist`, plus `GET …/message?messageId=ID:…` twice for each Message. After: `curdepth 5`, `lgetdate`/`lgettime` still blank, and `BOC 0` on all 5. Only `GET` may ever be used: `DELETE …/message` is a destructive get, and `POST` puts.

**b. Roles.**

| | v1 `GET /admin/qmgr/QM1/queue` | v3 MQSC `display` | v3 MQSC `alter` | `GET …/messagelist` |
|---|---|---|---|---|
| `ro`, only `MQWebAdminRO` | 200 | 200 | **403** MQWB0113E "permits only read-only operations" | **403** MQWB0108E "not granted … 'MQWebUser'" |
| `app`, only `MQWebUser` | **403** MQWB0118E "Not authorized to open 'SYSTEM.ADMIN.COMMAND.QUEUE'" | 403 MQWB0118E | 403 | 200 |

So listing needs `MQWebAdminRO` and Peeking needs `MQWebUser`, as #125 says. One Source's user needs both roles, plus OAM `BROWSE` and `INQ` on the queues it Peeks. GET authority isn't needed.

**c. What mqweb returns.**
- `messagelist` gives only `messageId`, `format` and `correlationId`. It gives **no time, no size, and no payload**. It takes `limit`, `messageId` and `correlationId`, but **no cursor or offset**. `attributes` is refused (MQWB0019E).
- A browse of one Message (v3) returns the payload with these headers: `ibm-mq-md-messageid`, `-correlationid`, `-expiry`, `-persistence`, `-priority`, and `ibm-mq-usr` (typed user properties, for example `tenant;"eu-shop";string,schemaVersion;3;integer`). There's **no put date or time, put application, backout count, CCSID or format**. **No API version exposes the backout count or the put time.**
- v1 and v2 give plain hex Message IDs, and have no `priority` or `ibm-mq-usr` headers. v3 gives `ID:`-prefixed IDs.
- **Order is delivery order, not oldest first.** Two Messages of priority 4 put at 00:51 were listed before three of priority 0 put at 00:50, as MQ delivers them (`MSGDLVSQ(PRIORITY)`).

**d. Non-text Messages.**
- A JMS TextMessage (`MQHRF2` with `jms_text`) reads fine: `messagelist` reports it as `MQSTR`, and its `usr` folder comes back in `ibm-mq-usr`.
- `MQFMT_NONE` (binary) returns **501 MQWB0309E** "The received or browsed message type is unsupported by the mqweb server", with **no message headers at all**. So nothing beyond `messagelist`'s ID, format and correlation ID can be shown.
- **A Message on the Dead-letter Queue has format `MQDEAD` (an MQDLH before the payload), which returns that same 501.** Every Message a queue manager dead-letters is unreadable through mqweb, its dead-letter reason included. Messages moved to a backout queue (`BOQNAME`) keep their format and read fine.

**e. Queues that can't be browsed.**
- Remote and model queues return 400 MQWB0312E.
- An unknown queue returns 404 MQWB0037E (reason 2085).
- A queue the user isn't authorized for returns 403 MQWB0103E.
- An alias resolves and lists its target's Messages.
- **`GET(DISABLED)` isn't reported.** With depth 1, `messagelist` returns `[]` and a single browse returns 204. Polyscope has to read the queue's `GET` attribute to say "browsing disabled".

**f. Discovering the Dead-letter Queue.** `POST /v3/admin/action/qmgr/QM1/mqsc` with `{"type":"runCommandJSON","command":"display","qualifier":"qmgr","responseParameters":["deadq"]}` returns `"deadq":"DEV.DEAD.LETTER.QUEUE"`, and works for `MQWebAdminRO`. It's a POST, but a display-only one, and it needs the `ibm-mq-rest-csrf-token` header.

**g. Listing queues.**
- On 10.0.1, **only v1 has `GET /admin/qmgr/{qm}/queue`**. v2 and v3 return 404 MQWB0116E.
- The forward path is MQSC `DISPLAY QLOCAL/QALIAS/QSTATUS` through `…/action/qmgr/{qm}/mqsc`.
- **Neither pages.** Each returns every queue in one response, so the tree's paging is Polyscope's own.

### 3. Does a user-supplied `solclientjs` work? **Yes, in both hosts.**

**Loading.** It's loaded with `createRequire(<package dir>/package.json)`, so its own dependencies resolve from the user's folder, never from the bundle. It runs **from the built electron-vite main bundle** (Electron 45.2.1, Node 24.22.1) and **from the built extension bundle in VS Code's extension host** (`@vscode/test-electron`, Electron 43.8.10, Node 24.22.1). Both connected as the read-only client user and Peeked `orders.in`'s 9 Messages.

**Identity and version, before use.**
- Before any of its code runs: `package.json` `name === "solclientjs"`, and `version` matches 10.x.
- After loading: `solace.Version` is `{version: "10.18.3", summary: "SolclientJS, 10.18.3, RELEASE, …", target: {node: true}}`. Its `version` must equal the package's, and `SolclientFactory.createSession` must be a function.
- Refusals seen:
  - "solclientjs 9.0.0 isn't a version Polyscope supports"
  - a fake package.json → "doesn't behave as solclientjs 10.18.3 for Node"
  - `node_modules/react` → "holds react, not solclientjs"
  - a missing folder → "No solclientjs found"
- The pre-load check stops wrong paths. It can't stop malicious code that claims the right name, because loading runs it.

**Peek.**
- Done with the queue browser as `reader`, whose queue permission is only **`read-only`**.
- Before and after, SEMP showed `spooledMsgCount 7`, `redeliveredMsgCount 0`, `txUnackedMsgCount 0`, `deletedMsgCount 0`, every `/msgs` entry `redeliveryCount 0, undelivered true`, `txFlows 0`, 30 queues, and no `reader` client. While bound: `txFlows 1`.
- The same user's consuming flow was refused ("Permission Not Allowed", 403).
- `secret.q` (`no-access`) → "Permission Not Allowed".
- A missing queue → "Unknown Queue".
- The final state after every probe was still all `redeliveryCount 0`, `undelivered true`.

**Follow.**
- Direct subscriptions `shop/orders/>` and `shop/*/failed` caught `shop/orders/eu/new` and `shop/payments/failed`, and not `shop/payments/ok`.
- A Message *published persistent* was delivered as direct too.
- While following, SEMP listed the client's subscriptions (both, plus its own `#P2P/v:…` inbox).
- After disconnect: no `reader` client, the same 30 queues, **no non-durable queue**, and 0 topic endpoints.

**Other things to know.**
- `getDeliveryCount()` throws "Endpoint does not report delivery count", unless the queue has delivery count enabled. Use the `redelivered` flag, or SEMP's `/msgs` `redeliveryCount` when there's a SEMP login.
- The time comes only from `getSenderTimestamp()`, if the publisher set one. Otherwise only SEMP's `spooledTime` (seconds) has it.
- **The browser has no selector.** `QueueBrowserProperties` has no such property, and unknown properties are silently ignored: `selector` returned all 7. It has no cursor either. So reading one Message again means browsing from the start until its Replication Group Message ID turns up. Load more means keeping the browser open, which holds one flow on the broker until disconnect, or browsing again and skipping.
- `QueueBrowser` has **`removeMessageFromQueue`**, the one destructive call on it. The Peek-only rule should be backed by a guard that nothing calls it.
- `solclientjs` logs INFO to the console by default, so set `logLevel = WARN`.
- Its default client name, which broker admins see, is `solclientjs/node-26.1.0-Linux-<kernel>-x64/<n>`. Should Polyscope set its own? (Question 6.)
- For a TEXT Message, `getBinaryAttachment()` returns the SDT-encoded string: 33 bytes for 30 characters. "Raw payload bytes" for Save a copy must be the string's UTF-8, not the attachment.
- The **packaging guard** must look for a marker only the library has (for example `solclientjs-exports`). Polyscope's own identity check contains the string `SolclientJS`.

### 4. What does SEMP v2 give? **Enough, with three traps.**

- **Depth is `collections.msgs.count`, not `spooledMsgCount`.** `spooledMsgCount` is cumulative. After the app consumed 1 of `payments.in`'s 3 Messages, `spooledMsgCount` was still 3 while `/msgs` listed 2. `GET /monitor/msgVpns/default/queues?count=100&select=queueName,msgs` returns the depth cheaply. Without `select`, each queue is about 3.5 KB of counters.
- **Paging.**
  - `count=N` gives pages sorted by name, with an opaque `meta.paging.nextPageUri` and no total.
  - `where=queueName==orders*` filters on the broker.
  - **`where` on any other attribute filters each page *after* paging.** `where=deadMsgQueue==orders.dmq&count=10` returned `[]` with a next page still to follow. So follow `nextPageUri` even through empty pages.
- **Dead-letter Queues.**
  - There is no flag. A queue is a Dead-letter Queue if any queue's `deadMsgQueue` names it, and every queue's default is **`#DEAD_MSG_QUEUE`**.
  - `select=queueName,deadMsgQueue` across all pages gave `{#DEAD_MSG_QUEUE, orders.dmq}`.
  - **`#DEAD_MSG_QUEUE` starts with `#`**, so "hide `#…`" would hide the default Dead-letter Queue.
  - Real system queues look like `#P2P/QTMP/v:…/…`, with `durable: false` and `createdByManagement: false`. `#DEAD_MSG_QUEUE` has `durable: true` and `createdByManagement: true`.
  - The rule: hide non-durable and `#…` queues, except `#DEAD_MSG_QUEUE` and any queue named as a `deadMsgQueue`.
- **Per-message metadata without payloads.** `/queues/{q}/msgs` gives `msgId`, `replicationGroupMsgId`, `redeliveryCount`, `spooledTime`, `attachmentSize`/`contentSize`, `undelivered` and `dmqEligible`. That's a metadata-only list with no `solclientjs` needed. (Question 4.)
- **Who can see what.**
  - A client username (`reader`) gets **401 on every SEMP path**: SEMP logins are separate management users.
  - A management user with global access `none` and VPN default access `read-only` can read `/queues`, `/msgs`, `/clients` and the config API. Its writes are refused.
  - That user can't be created through SEMP v2 on the software broker (`/usernames` → 400 "No paths found"). It took the CLI.
  - A refusal comes back as **HTTP 400 with `meta.error.status: "UNAUTHORIZED"`** (code 72), not 401 or 403. Bad credentials give 401.
  - `GET /monitor/about/user` and `/about/user/msgVpns` say which access a login has, which suits Test connection.

### CI and cloud-services notes for #126 and #128

- **Solace 10.26 refuses to start** ("POST Violation [022] … Hard resource limit nofile 524288 is required") with the `--ulimit nofile=2448:42192` older docs give. Use `nofile=2448:524288`.
- **Under rootless podman**, Solace also needs `--user 1001:0`, because its default user 1000001 is outside a 65,536-wide subuid range.
- Solace uses about 1.5 GB of memory, its image is 1.8 GB, and SEMP answers after about 60 s.
- The MQ image needs `MQ_ADMIN_PASSWORD`/`MQ_APP_PASSWORD`. mqweb answers on 9443 with a self-signed certificate after about 45 s. MQ uses about 370 MB of memory and its image is 0.9 GB.
- The image has no setting for a user with only `MQWebAdminRO`, so the prototype edited `mqwebcontainer.xml` in place (`brokers.sh`).
- To seed MQ test Messages of other formats (binary, `MQDEAD`, `MQHRF2`), load a `dmpmqmsg` file (`mq-messages.py`). Read backout counts for the Peek-only check with `dmpmqmsg -i`, because mqweb can't.

### What changed in the tickets

I edited #125 (story 24), #126, #127, #128, #129, #130 and #132 where an answer contradicted them. Each now ends with a "Prototype findings (#134)" note. #133 was confirmed as written and just gets a note.

### Questions this raises

1. **MQ's Dead-letter Queue is unreadable through mqweb.** Every dead-lettered Message is `MQDEAD` and returns 501 with no properties. Only the ID, format and correlation ID from `messagelist` are left. The Dead-letter Queue is a headline use case (#125's problem statement), and ADR 0012's consequence ("any other Message shows its properties") isn't true. Should Polyscope accept this and document it, show the list with an "unreadable through mqweb" note, or revisit ADR 0012 and add the native client as an option sooner?
2. **"Oldest first" or "in delivery order"?** Both brokers browse in delivery order, which is priority before age on MQ. User story 29 already gives delivery order as the reason. Should the glossary rule, #125 and #127 say "in delivery order"?
3. **MQ list rows.** mqweb has no put time at all. Size and preview need one browse per row, so 100 GETs for a page of 100. Should a row show ID, format and correlation ID, with size and preview filled as rows come into view and no time column on MQ? Or should it browse every row up front?
4. **Solace without `solclientjs`.** SEMP's `/msgs` gives each Message's ID, spool time, size and redelivery count without its payload. Should a Source with SEMP but no `solclientjs` show that metadata-only list, instead of only "install solclientjs"? ADR 0013 rejected metadata as the whole answer, not as a fallback.
5. Should **Pretty-print** remember its last state, for the session or per Source, while still starting raw?
6. Should Polyscope set its own Solace **client name** (for example `polyscope/<random>`)? The default shows broker admins the Node and kernel versions.

### Corrections after review

- **Evidence is now all scripted.** `mq-evidence.sh` seeds MQ and runs `mq-peek.mjs` between two `dmpmqmsg -i` reads of every Message's backout count, and of depth and LGETDATE/LGETTIME. The earlier version of `mq-peek.mjs` read a backout header mqweb never sends, so its own output wasn't the evidence; the `dmpmqmsg` reads were. `semp-probe.sh` makes question 4's SEMP calls. `solclient-refusals.sh` makes the wrong folders the identity check refused. `solace-seed.sh` now records the CLI step for `vpn-ro`.
- **The 7 → 9 count on `orders.in`.** `solace-follow.mjs` publishes two Messages under `shop/orders/…`, which `orders.in` subscribes to. Both were spooled there, the direct one promoted. So the peeks in both hosts that ran after it saw 9. Counts were compared before and after each probe, never across scripts.
- **The `alter` refusal** was rechecked with a real write (`parameters: {descr: …}`): 403 MQWB0113E for `ro`, and DESCR unchanged.
- **Pretty-print and numbers.** The `34.989999999999995` in the screenshot came from the fake data itself, not from a JSON round trip. The real risk is large integers: `JSON.parse` turns `12345678901234567891` into `12345678901234567000`. #130's note was corrected.
- **What the UI verdict rests on.** The properties panel was judged with fake MQ properties that mqweb can't supply: put time, put application, backout count, CCSID and format. A real MQ panel has about half the rows. The list's "showing the oldest 100" wording also predates finding 2c (delivery order).
- **The MQDEAD finding** rests on one hand-built MQDLH Message (`mq-messages.py`), not on one the queue manager dead-lettered itself. Its format is the same `MQDEAD`, which is what mqweb refuses.
