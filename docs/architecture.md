# Architecture

This is a map of how Polyscope is built: which layers it has, what each one owns, how they talk to each other, and where new code goes. It's written for developers joining the project, whatever they worked on before. If you've built web apps, backend services, or VS Code extensions, the [Mental model](#mental-model) section translates Polyscope's pieces into terms you already know.

Related reading:

- [`GLOSSARY.md`](../GLOSSARY.md): the domain's vocabulary (Source, Source Type, Environment, Follow, Large File…). This doc uses those terms as defined there.
- [`docs/adr/`](adr/): why things are the way they are (Electron, the Extension Copy, updates, portable builds).
- [Development](development.md): building, testing, debugging and releasing.

## Contents

- [At a glance](#at-a-glance)
- [Mental model](#mental-model)
- [Tech stack](#tech-stack)
- [Repository map](#repository-map)
- [The layers](#the-layers)
  - [1. Shared contract](#1-shared-contract-srcshared)
  - [2. Core](#2-core-srcmaincore)
  - [3. Hosts](#3-hosts-srcmain-and-srcextension)
  - [4. Bridge](#4-bridge-srcpreload-and-srcextensionbridge)
  - [5. UI](#5-ui-srcrenderer)
- [How the layers interact](#how-the-layers-interact)
- [State and persistence](#state-and-persistence)
- [Errors](#errors)
- [Security model](#security-model)
- [Build, packaging and distribution](#build-packaging-and-distribution)
- [Testing](#testing)
- [Where does it go?](#where-does-it-go)
- [Adding a Source Type](#adding-a-source-type)

## At a glance

Polyscope is a read-only viewer for files, logs and message brokers' Queues from several kinds of backend: local folders, folders on servers over SSH, S3-compatible buckets, Azure blob containers, files inside Kubernetes pods, and the logs of Kubernetes and Docker containers, CloudWatch Logs and systemd's journal, IBM MQ queue managers and Solace Message VPNs. It ships in two forms that share almost all their code:

- **The desktop app**: an Electron app for Windows, macOS and Linux.
- **The Extension Copy**: a VS Code extension that runs the same core and the same UI components inside VS Code (ADR 0005).

The whole codebase is TypeScript. It splits into five layers:

```mermaid
flowchart TB
  subgraph UI["UI — src/renderer (React + Monaco)"]
    App["Desktop: App.tsx<br/>(sidebar + tabs + viewer + status bar)"]
    Ext["Extension webviews:<br/>sidebar.tsx, viewer.tsx"]
  end
  subgraph Bridge["Bridge — window.polyscope"]
    Preload["src/preload<br/>Electron IPC"]
    PostMsg["src/extension/bridge<br/>webview postMessage"]
  end
  subgraph Hosts["Hosts"]
    Main["src/main<br/>Electron main process"]
    ExtHost["src/extension<br/>VS Code extension host"]
  end
  Core["Core — src/main/core<br/>Sources, Follows, Large Files, settings, secrets"]
  Shared["Shared contract — src/shared<br/>CoreApi, types, settings rules"]
  Backends[("Local disk · SSH servers · S3 · Azure Blob · Kubernetes API · Docker Engine · CloudWatch Logs · journalctl · IBM MQ's mqweb · Solace's SEMP and messaging")]

  App --> Preload --> Main --> Core
  Ext --> PostMsg --> ExtHost --> Core
  Core --> Backends
  Shared -. "types used by every layer" .- Core
  Shared -.- UI
```

The one idea to hold onto: **the core is a plain Node.js library with a single typed API (`CoreApi`), and everything else is a way of reaching it.** The UI never touches a disk, a bucket or a cluster; it asks the core. The core never touches the DOM or Electron; a host hands it what it needs.

## Mental model

Polyscope's layers line up with ones you've probably seen elsewhere:

| Polyscope | If you come from web/backend | If you come from desktop/mobile |
| --- | --- | --- |
| **Core** (`src/main/core`) | The backend service: domain logic, data access, integrations | The model/service layer |
| **`CoreApi`** (`src/shared/core-api.ts`) | The API schema (like an OpenAPI spec or a gRPC `.proto`), shared by client and server | The service interface |
| **Electron main process** (`src/main`) | The server process hosting the service, plus OS access (dialogs, clipboard, updates) | The app delegate / application host |
| **IPC / `postMessage`** | HTTP/RPC transport | Platform channels / XPC |
| **Preload** (`src/preload`) | A generated API client, exposed as `window.polyscope` | The binding layer |
| **Renderer** (`src/renderer`) | A React single-page app, no router, no server rendering | The view layer |
| **Core events** (`onFollowEvent`…) | Server push (WebSocket/SSE) | Notifications / observers |

Electron runs an app as at least two processes. The **main process** is Node.js: it can use the filesystem, the network and native libraries. The **renderer process** is Chromium showing a web page, sandboxed, with no Node.js at all. They talk through IPC (inter-process communication), which serializes messages much as HTTP does. Polyscope's renderer is locked down (`contextIsolation`, `sandbox`, no `nodeIntegration`), so the only way it can do anything outside its page is through the small `window.polyscope` object the preload script exposes.

A VS Code extension has the same split: the **extension host** is a Node.js process (main's counterpart), and **webviews** are sandboxed web pages (the renderer's), talking through `postMessage`. That's why the same core and UI fit both.

## Tech stack

| Concern | Choice | Notes |
| --- | --- | --- |
| Language | TypeScript (strict, `noUncheckedIndexedAccess`) everywhere | One language across processes (ADR 0002) |
| Desktop shell | [Electron](https://www.electronjs.org/) | Chosen over Tauri/Wails for identical rendering on every OS (ADR 0002) |
| Build | [electron-vite](https://electron-vite.org/) (Vite) for the app; Vite directly (`scripts/build-extension.mts`) for the extension | `@shared/*` path alias in every bundle |
| UI | React 19, plain CSS (`src/renderer/src/styles/app.css`) | No state library, no router, no CSS framework |
| Editor | [Monaco](https://microsoft.github.io/monaco-editor/), the editor in VS Code, read-only | Its language workers are set up in `monaco.ts` |
| SSH | `ssh2` | SFTP over one connection per Source (commands over more, past the server's MaxSessions); host keys checked against `known_hosts` (ADR 0006) |
| S3 | `@aws-sdk/client-s3` | Keys, or AWS profiles including SSO |
| CloudWatch Logs | `@aws-sdk/client-cloudwatch-logs` | Signs in as S3 does; only APIs not billed per use (ADR 0008) |
| Azure Blob Storage | `@azure/storage-blob`, `@azure/identity` | A storage account's connection string, a SAS, or Azure's default credential chain (`az login`, `AZURE_*` variables, managed identity) |
| Kubernetes | `@kubernetes/client-node` | Uses the user's kubeconfig, as `kubectl` does; exec over WebSocket for pod files |
| Updates | `electron-updater` + GitHub Releases | Installed where possible, offered as a download elsewhere (ADR 0003) |
| Packaging | `electron-builder` (NSIS, portable, zip, dmg, AppImage, deb, rpm); `@vscode/vsce` for the `.vsix` | `electron-builder.yml` |
| Unit/integration tests | Vitest | `src/**/*.test.ts` |
| End-to-end tests | Playwright (driving Electron), `@vscode/test-electron` (driving VS Code) | `tests/smoke`, `tests/extension` |
| CI/CD | GitHub Actions | `.github/workflows/ci.yml`, `release.yml` |

Everything but `electron-updater` is a `devDependency`, because Vite bundles it into the app. `electron-updater` is left out of the bundle and shipped from `node_modules` by electron-builder.

## Repository map

```text
src/
  shared/          The contract between layers. Types and pure rules only; no Node or DOM APIs.
    core-api.ts      CoreApi, CoreEvents, every request/response type, error codes
    settings.ts      Settings, their defaults and validation (used by core and Settings dialog alike)
    search.ts        Building the search RegExp (core and UI must agree)
    updates.ts       Update status types
  main/            The Electron main process (desktop host)
    index.ts         App start-up: window, security settings, wiring core to IPC
    ipc.ts           IPC handlers: core calls, events, dialogs, clipboard, updates, diagnostics
    core-call.ts     Dispatches a serialized call to the core, turning errors into values
    updates.ts, update-engines.ts   Self-update logic (ADR 0003)
    app-log.ts, diagnostics.ts, redact.ts   Local log and "Copy diagnostics"
    login-shell-path.ts   Loads the login shell's PATH (for kubeconfig exec plugins)
    core/            THE CORE: host-independent Node.js library
  preload/         The desktop bridge: exposes window.polyscope over IPC
  renderer/
    index.html       The desktop page
    src/             The UI: React components, hooks, view-model logic, Monaco setup, i18n, styles
    extension/       Entry pages for the Extension Copy's webviews (sidebar, viewer tab)
  extension/       The VS Code extension host: activation, FileSystemProvider, webviews, SecretStorage
    bridge/          postMessage bridge: protocol, host side, webview side
extension/         The extension's manifest (package.json), README and icon; builds land in extension/dist
tests/
  smoke/           Playwright tests against the built desktop app
  extension/       Integration tests in a real VS Code
  kind/            Kubernetes objects the Kubernetes integration tests seed a cluster with
scripts/           Extension build, icon rendering, README screenshots
build/             App icon and NSIS installer script
docs/              User docs, ADRs, this file
```

## The layers

### 1. Shared contract (`src/shared`)

The contract every other layer agrees on. Its main file, `core-api.ts`, defines:

- **`CoreApi`**: every request the UI can make, as `async` methods: Source management (`addSource`, `editSource`…), connecting and browsing (`connect`, `expand`), reading (`openFile`, `openLog`, `readLargeFileLines`…), following (`followLog`, `followFile`, `followTopic`, `pauseFollow`…), helpers for dialogs (`listKubeContexts`, `listAwsProfiles`…), and settings.
- **`CoreEvents`**: what the core pushes without being asked: settings changes, a Source going to Error by itself, Follow updates, Large File caching progress, Large File search results.
- **The data types** passed both ways: `NewSource` (what a dialog submits), `SourceInfo` (what the core hands out), `TreeNode` (rows in the sidebar tree), `OpenedFile` (a file ready to show), `FollowEvent`, and so on. Most are discriminated unions on `type`, `kind` or `view`, so a `switch` narrows them.
- **`CoreErrorCode`**: every way a call can fail, as a string code the UI maps to a message.
- **`coreMethods`**: the list of method names, used at runtime to reject unknown calls.

Rules for this layer:

- **Everything must survive serialization.** These values cross IPC (structured clone) and `postMessage` (JSON), so no functions, classes, `Map`s or `Date`s. Bytes travel as `Uint8Array` only where noted, and timestamps as numbers or RFC 3339 strings.
- **No platform APIs.** It's imported by Node code and browser code alike.
- **Rules both sides need live here.** `settings.ts` validates settings for the core (which enforces them) and for the Settings dialog (which checks as you type), so the two can't disagree.

### 2. Core (`src/main/core`)

The core is where Polyscope's behaviour lives. It's a Node.js library with no dependency on Electron or VS Code: `createCore({ dataDir, secrets, cacheDir })` returns an object implementing `CoreApi & CoreEvents` (plus `CoreFiles`, a few extra reads the VS Code file system provider needs). Each host constructs one and passes in where to keep data and how to encrypt secrets.

Inside, it's organized as a façade over pluggable backends:

```mermaid
flowchart TB
  Facade["core.ts — createCore()<br/>validates input, owns state, routes calls"]

  subgraph Stores["Persistence"]
    Registry["registry-store<br/>sources.json"]
    Envs["environment-store<br/>environments.json"]
    SettingsS["settings-store<br/>settings.json"]
    Secrets["secret-store<br/>secrets.json (encrypted)"]
  end

  subgraph Engines["Engines (backend-agnostic)"]
    Content["file-content<br/>encoding, binary sniffing, gzip/zstd"]
    Large["large-file, large-file-cache,<br/>large-file-search, line-index"]
    LogFollow["log-follow<br/>Follow a Log Stream"]
    FileFollow["file-follow<br/>Follow a growing file"]
  end

  subgraph Abstractions["Backend contracts"]
    FS["FileSource interface<br/>listChildren · stat · read(range)"]
    LS["LogSource interface<br/>listChildren · readLog · followLog · containerInstance"]
    MS["MessageSource interface<br/>listPage, peek, readMessage, followTopic"]
  end

  subgraph Impl["Source Type implementations"]
    Local["local-file-source<br/>node:fs"]
    SSH["ssh-file-source<br/>SFTP over ssh-connection"]
    S3["s3-file-source<br/>AWS SDK"]
    Azure["azure-blob-file-source<br/>Azure Storage SDK"]
    OS["object-store-file-source<br/>keys as folders, paging"]
    KF["kubernetes-file-source<br/>→ shell-file-source over pod exec"]
    KL["kubernetes-log-source<br/>Kubernetes API"]
    DL["docker-log-source<br/>Docker Engine API"]
    CW["cloudwatch-log-source<br/>AWS SDK"]
    JL["journal-log-source<br/>journalctl, systemctl"]
    MQ["ibm-mq-message-source<br/>mqweb's REST API"]
    SOL["solace-message-source<br/>SEMP v2 · user-supplied solclientjs"]
  end

  Facade --> Stores
  Facade --> Engines
  Engines --> FS
  Engines --> LS
  Facade --> FS
  Facade --> LS
  Facade --> MS
  FS --> Local & SSH & OS & KF
  OS --> S3 & Azure
  LS --> KL
  LS --> DL
  LS --> CW
  LS --> JL
  MS --> MQ
  MS --> SOL
```

#### The façade: `core.ts`

`createCore` holds the core's in-memory state and implements every `CoreApi` method:

- **The registry**: the list of Sources and the order of their sidebar groups, loaded from disk at start-up. Every change goes through `commit()`, which applies it, saves it, and rolls the in-memory state back if saving fails.
- **Connections**: a `Map` from Source id to its state (`connecting`, `connected` with its backend, or `error`). No entry means Disconnected. `connect()` builds a backend for the Source and lists its root. `disconnect()` drops it, stopping its Follows and Large File caching. A backend whose connection drops by itself (an SSH Files Source's, `FileSource.onDropped`) stays Connected but is marked dropped: its Follows end (`connectionLost`) and its caching stops, and the next call that needs it connects once more, putting the Source in Error, told through `onConnectionEvent`, if that fails.
- **Open Large Files, Follows and searches**, by id, so the UI can refer to them in later calls.
- **Validation**: every input from the UI is checked and normalised here (URLs, namespaces, line counts, encodings…), because the UI is untrusted input as far as the core is concerned.

#### Backend contracts: `FileSource`, `LogSource` and `MessageSource`

Every Source Type implements one of three small interfaces, and the façade and engines only ever talk to those interfaces:

- **`FileSource`** (`file-source.ts`): `listChildren(path, cursor?)` (paged), `stat(path)`, `read(path, { offset, length })`, and optionally `foldedChild(path)`. Byte-range reads are the key design choice: they let the core read a file's last lines, sniff its encoding, or page through a multi-gigabyte file without downloading all of it, on every backend.
- **`LogSource`** (`log-source.ts`): `listChildren` (groups and Log Streams, which may have children of their own; in Kubernetes Logs, groups → Workloads → pods → containers), `logStreamAt`, `readLog` (tail lines, timestamps, Previous Log, Since), `readLogBack` (the last lines before a place it gave, from a Source Type that can read further back, which the façade offers as `readEarlierLog`), `followLog` (a live connection), and `currentRun` (to notice restarts). A Log Source Type declares its `capabilities` (Previous Log, restarts, per-node status, Since) and is only asked for what it declares: the façade refuses a Previous Log or a Since it doesn't have and drops status and restarts it doesn't offer, a Follow without restarts ends with its stream, and the log view and sidebar show only what it offers (ADR 0007). A single Log Stream may narrow that further, saying (in its node and in `logStreamAt`) it has no Previous Log and doesn't restart, never claiming what its Source Type lacks; the façade and Follow check its answer too, so it offers no Previous Log and its run isn't looked at (ADR 0010).
- **`MessageSource`** (`message-source.ts`): `listPage`, a page of the nodes under one: the root's group of Queues, then the Queues, each with its depth, the Dead-letter Queue marked, and the broker's own system ones left out; `peek`, a page of a Queue's Messages in delivery order, from the cursor the page before came with, and how many are waiting in all, if the broker tells; and `readMessage`, one Message by its Queue and ID: its properties and payload bytes, or why its payload can't be read, failing with `MESSAGE_GONE` once it has left the Queue. `followTopic`, from a Source Type with Topic Subscriptions, gives each Message published to one from then on, until it's stopped, its connection drops or the Message Source is closed; `saveTopics` has it list other saved ones, so that editing them leaves the connection, and the Follows over it, alone. A backend whose list doesn't tell a Message's size and payload offers `peekDetails` too, which the UI calls for the Messages in view. Its `capabilities` say whether its Queues can be Peeked, which the façade notes on each Queue if not, whether it can Follow Topic Subscriptions, noted on each likewise, whether it tells depths, which the façade drops if not, and when a Message was put. It only ever Peeks: nothing in it may take, change or publish a Message (ADR 0011).

Paths are Source-relative and `/`-separated, with `''` for the root, whatever the backend. Backends throw `CoreError` with a code, never raw SDK errors.

Each interface has a **contract test suite** (`file-source-contract.ts`, `log-source-contract.ts`, `message-source-contract.ts`) that each implementation runs against its own backend, so they all behave alike. The Log Source suite takes the capabilities the Source Type declares and checks only those, and of a Log Stream only those it doesn't say it lacks; it also runs against an in-memory fake (`fake-log-source.ts`), which the façade's tests stand in for a cluster. The Message Source suite works the same way, with its own fake (`fake-message-source.ts`).

#### Source Type implementations

| Source Type | Implementation | How it reaches its backend |
| --- | --- | --- |
| Local Filesystem | `local-file-source.ts` | `node:fs`; on Windows, `cmd.exe dir /a:h` to find hidden files |
| SSH Files | `ssh-file-source.ts` + `ssh-connection.ts` + `ssh-config.ts` + `ssh-agent.ts` + `host-keys.ts` | SFTP through `ssh2`, over one connection per Source opened on connect and closed on disconnect (`FileSource.close`). `ssh-connection.ts` signs in (with a key file, the SSH agent or a password) and checks the host key, going through any ProxyJump bastions first, each over a channel the one before forwards and each with its host key checked, for other Source Types that reach a host over SSH to reuse. Behind its one connection it pools more to the same server for commands: once the server refuses a channel on a connection with some open (MaxSessions), commands go over another, signed in to the same way (through the same bastions, one more channel forwarded), opened one at a time, no more than 16, and closed once nothing runs on it; SFTP stays on the first, which dropping drops them all; `ssh-config.ts` reads `~/.ssh/config` and the files it `Include`s (Host patterns first-match-wins, HostName, User, Port, IdentityFile, ProxyJump; a host needing ProxyCommand fails with UNSUPPORTED_SSH_OPTION) and routes a host through its bastions, settings typed in the Source winning over the config's; `ssh-agent.ts` finds the agent: SSH_AUTH_SOCK's, and on Windows then Pageant's (through `ssh2`'s `pagent.exe`, shipped as an extra resource, and in the Extension Copy beside its bundle) and the OpenSSH agent's pipe; `host-keys.ts` reads `~/.ssh/known_hosts` (never writing it) and keeps the keys the user trusts in Polyscope in `trusted-host-keys.json`, forgetting a server's when the last Source on it is deleted |
| S3-compatible Storage | `s3-file-source.ts` → `object-store-file-source.ts` | `@aws-sdk/client-s3` (`ListObjectsV2`, `HeadObject`, ranged `GetObject`); custom CA bundles and proxies through `network-agents.ts` |
| Azure Blob Storage | `azure-blob-file-source.ts` → `object-store-file-source.ts` | `@azure/storage-blob` (list by hierarchy, blob properties, ranged downloads) through the account's connection string, a SAS URL or token (`@shared/azure-sas` reads one, for the dialog too, to fill in the account and container), or a Microsoft Entra token from `DefaultAzureCredential` (`azure-credential.ts`, its token requests through the Source's agents, bar managed identity endpoints, reached directly); a Data Lake Gen2 account's directories (blobs marked `hdi_isfolder`) read as folders through the same Blob endpoint; the same CA bundles and proxies as S3, through `network-agents.ts` |
| Kubernetes Files | `kubernetes-file-source.ts` → `shell-file-source.ts` + `kubernetes-exec.ts` | Finds the Workload's pods through the Kubernetes API, then runs small POSIX `sh` scripts (`stat`, `dd`…) in the container over the exec API, as `kubectl exec` does |
| Kubernetes Logs | `kubernetes-log-source.ts` | Kubernetes API: lists Workloads, pods and containers; reads and streams container logs; reads the namespace's Events as a Log Stream, and a pod's or Workload's (`events/` then its path, not listed; a Workload's going by who owns what, objects since deleted by the names Kubernetes generates for them, and, while followed, reading an object an Event names that it didn't own at first to see whether it does now), and follows them by listing them, then watching from that list (`?watch=true`, bookmarks on), each change a line of its own: a watch the API server ends is watched again from the last resourceVersion it sent; one it no longer can ("410 Gone") lists them again, from the last line sent, after a mark (`startedOver`) |
| Docker Logs | `docker-log-source.ts` | Docker Engine HTTP API over the engine its Docker context reaches (`docker-contexts.ts`: a Unix socket, a named pipe, TCP with the context's TLS material, or an `ssh://` host, where `docker-ssh.ts` runs `docker system dial-stdio` on channels of an SSH connection from `ssh-connection.ts`, a few kept open for short requests and one per Follow), its version agreed from `/version`: lists every container, grouped by its Compose labels, inspecting those listed for their Container Status (`container-status.ts`) and restarts, and reads and streams its log, taking apart the frames stdout and stderr are multiplexed into unless it has a TTY. A Follow carries on across restarts, from the end of the last run; a log driver the engine can't read back gives LOG_UNAVAILABLE naming it |
| systemd Journal | `journal-log-source.ts` | `journalctl` and `systemctl`, with arguments built by Polyscope: a unit's name only once it's checked against systemd's rules, and as an `--unit=` argument. On this machine they're spawned directly, never through a shell; on a host over SSH, they run on exec channels of the Source's one connection (`ssh-connection.ts`, which opens more to the host for commands past its MaxSessions, signed in as an SSH Files Source is; ADR 0006 keeps files on SFTP, but fixed commands may run over exec), each argument single-quoted for the server's shell, and a command is stopped by closing its channel. The tree is the units with entries of their own (`journalctl --field=_SYSTEMD_UNIT`), with their active states from one `systemctl list-units --all` (its JSON output, or its plain one on systemd before 246; none at all if `systemctl` fails). A log is `journalctl --unit --output=json`, each entry a line: its timestamp, its priority as a log level unless notice or info, then its message; a Since is `--since=@<seconds>`, to the start of its second, the last `--lines` of those since it. A Follow is `journalctl --follow --since=@<seconds>`, ended by stopping the process; the journal is continuous across restarts. `journalctl` missing (over SSH, the shell's `not found`, exit 127) gives NO_JOURNAL; its words about insufficient permissions, PERMISSION_DENIED naming the `systemd-journal` and `adm` groups |
| CloudWatch Logs | `cloudwatch-log-source.ts` | `@aws-sdk/client-cloudwatch-logs`, signing in as S3 does (`aws-sign-in.ts`) and reaching its endpoint through S3's agents (`network-agents.ts`: CA bundle, proxy), and only through the APIs not billed per use (ADR 0008): `DescribeLogGroups` and `DescribeLogStreams` list log groups and their streams a page at a time, newest event first; `GetLogEvents` reads a stream from either end. A log group is a Log Stream with its streams as children: `FilterLogEvents` reads its merged log, its streams' events interleaved by time, each line starting with a short form of its stream's name, back over a recent window that widens until there are enough lines or it reaches the group's start (a span with more than a page of events is halved, its later half read first). Reading further back goes on from the time of the first line read, skipping the lines at that time read already. A Since is each request's start time: it reads back no further than that, and the place it gives to read further back from keeps the Since. Follow polls: each Source has one poller, a round every 2 s asking once for each Followed log (`GetLogEvents` from a stream's forward token, `FilterLogEvents` for a group from its last event's time, dropping events seen already by id, so new streams join in); a throttled round doubles the wait, up to 30 s, and the Follows report themselves slowed until a round goes through. An IAM denial names the `logs:` action it needs (`MISSING_PERMISSION`); an SSO profile whose session has ended, for S3 too, the `aws sso login` to run (`AWS_SSO_LOGIN_REQUIRED`). Names stand in path segments with the division slash (∕) in place of `/` |
| IBM MQ | `ibm-mq-message-source.ts` + `broker-http.ts`, `queue-tree.ts`, `client-certificate.ts` | The administrative REST API of the queue manager's mqweb server (ADR 0012), over `node:http(s)` with `network-agents.ts`'s agents (CA bundle, proxy, client certificate), signing in with HTTP basic authentication or the certificate. One `GET` lists every queue with its depth, in version 1 of the API, the only one with a list of queues; mqweb doesn't page, so the pages are cut from that list, read again for each first page. The Dead-letter Queue comes from the MQSC command `DISPLAY QMGR DEADQ`, the one `POST` it makes, which changes nothing; an mqweb that can't run it leaves none marked. A missing role is told apart from a refused sign-in by mqweb's own error codes. Peeking uses the messaging REST API, version 2 from MQ 9.1.5 and version 1 before, back to 9.1.3. It lists Message IDs from the first on, with no way to start further in, so the next page is found by listing more and leaving out those already shown; each Message's size and preview take a request of their own, six at a time. One Message is read with version 3 from MQ 9.3, which alone tells its priority and user properties; the list, asked for just its ID, tells its format, and all there is of one that isn't text. A Queue with `GET(DISABLED)` lists as empty, so the `GET` attribute of one that does is read, and its target's if it's an alias. |
| Solace PubSub+ | `solace-message-source.ts` + `solace-messaging.ts`, `solclient.ts`, `broker-http.ts`, `queue-tree.ts`, `client-certificate.ts` | The monitor API of the broker's SEMP v2 (ADR 0013), signed in to and reached as mqweb is; every request is a `GET`. Without a SEMP login, the Queues are those the user named. They're Peeked with Solace's own client, `solclientjs`, which the user supplies: `solclient.ts` loads it from the folder in Settings, checking what it says it is before running it and what it is after, and `solace-messaging.ts` signs in with it, over one session a Source for Peeking, and one more for each Topic Subscription being Followed, so that stopping it leaves nothing of it on the broker, reached directly, as the client can't use a proxy. `solclient.ts` declares only the parts of the client Polyscope may use, leaving out all that takes a Message, the queue browser's `removeMessageFromQueue` included. A browser starts at the queue's first Message and never says it has reached the last: once it goes quiet, a round trip on the same connection tells whether a large Message is still on its way. That takes half a second, so when SEMP tells the queue's depth, read just before, the browser is done after that many instead. The client throws for a user property that's an integer of more than 48 bits; `solace-messaging.ts` reads it from the field's text, which has it exactly up to 2^53. What can't be Followed (`topic-subscription.ts`) is refused as it's saved too. A Follow subscribes directly, at the lowest priority, so that a Message for only one subscriber goes to an application, and shared subscriptions are refused, as they'd take Messages from those sharing them. A direct Message has no ID and can't be read again, so `topic-list.ts` keeps the latest of those a Follow caught, to open, until its tab closes (`closeTopicList`). SEMP pages its list of queues, but marks no Dead-letter Queue: one is a queue any other names as its `deadMsgQueue`, so every page is read, for each first page of the tree, and the tree's pages are cut from that. Only the query of SEMP's next-page URL is used, as the URL is at the address the broker knows itself by. SEMP lists no queues for a Message VPN that isn't there, rather than failing, so the VPN itself is looked up too. Depth is the count of the queue's `msgs`, not `spooledMsgCount`, which only ever grows. |

Supporting modules: `broker-http.ts` (requests to a broker's management API, signed in with a password or client certificate, and what failing to reach it means), `queue-tree.ts` (a Message Source's tree, its pages cut from a list of every Queue), `kubeconfig.ts` (loads `KUBECONFIG` or `~/.kube/config`), `kubernetes-api.ts` (shared API helpers and error mapping), `pod-status.ts` (Pod Status and Ready Count), `container-status.ts` (Container Status, and a Docker container's current run), `docker-contexts.ts` (the Docker CLI's contexts, and the engine a context or `DOCKER_HOST` reaches), `rbac.ts`, `aws-profiles.ts`, `aws-sign-in.ts`, `proxy-env.ts`, `network-errors.ts`, `network-agents.ts` (the agents S3, Azure Blob Storage, CloudWatch Logs, IBM MQ and Solace SEMP requests go out through: a CA bundle trusted, and a Source's proxy, or else the one `proxy-env.ts` reads from the environment for each request's host, as kubeconfig's clusters are reached; and direct ones, for Azure's managed identity endpoints).

`object-store-file-source.ts` is a `FileSource` built on any store keeping objects by key: it shows key prefixes up to a `/` as folders, pages listings, and lists an object and a prefix sharing a name as a file and a folder. S3 and Azure Blob Storage each adapt their SDK to its small `ObjectStore` interface.

`shell-file-source.ts` is a `FileSource` built on any "run this `sh` script" function, and so isn't tied to Kubernetes. SSH Files doesn't use it: SFTP maps straight onto `FileSource` (ADR 0006).

#### Engines

These do the heavy lifting on top of the contracts, so every backend gets them for free:

- **`file-content.ts`**: decides how to show bytes: detects text encodings and binary files, decompresses gzip and zstd as a stream, makes hex dumps.
- **`pretty-print.ts`**: lays out a Message's JSON or XML payload for `decodePayload`, by moving only the whitespace between its tokens, never parsing it into values and back, which would round large numbers.
- **Large Files** (`large-file.ts`, `large-file-cache.ts`, `line-index.ts`, `large-file-search.ts`): a file over the threshold (50 MB by default) opens end-first. The core reads its last lines straight away, then copies the whole file into a size-capped LRU disk cache in the background (local, uncompressed files are read in place instead), building a sparse index of line offsets as it goes. After that, `readLargeFileLines` can jump to any line, and `searchLargeFile` runs a regex over the cached file, streaming matches back as events.
- **Save a copy** (`save-copy.ts`): copies a file's bytes as stored to a place on this computer, a range at a time, into a part file beside it that's renamed into place once whole and removed if the save is cancelled or fails. The core starts one through `saveCopy` (`CoreSaves`), which only a host calls, with the place the user picked in the host's own Save dialog: the renderer can say which file to save, never where to write. Progress comes as `SaveCopyEvent`s, and `cancelSaveCopy` stops one. A log view's lines are saved the same way, by `saveLogCopy`, from the text the renderer holds, which the host passes on with the place picked; and so is a Message's payload, by `saveMessageCopy`, from the bytes its tab holds, with its properties in a `.properties.json` beside it if asked, neither put in place without the other. The user agrees only to the copy's place, so a `.properties.json` there already is replaced only along with the copy it goes with, and otherwise refuses the save.
- **Escape sequences** (`ansi.ts`): ANSI escape sequences are removed from every log where the core produces its lines: a Log Stream's lines as read and as Followed (in `core.ts`, for every Source Type), a file that opens as a log (its language `log`, decided when it opens, and its bytes for VS Code's editor in the Extension Copy), and a Large File's lines as decoded for paging and search, before a long line is cut short. Other files, and the bytes Save a copy copies, are left as stored.
- **Follows** (`log-follow.ts`, `file-follow.ts`): keep a view up to date. A Log Stream Follow holds a connection to its backend (a stream from the Kubernetes API, or a place in a CloudWatch Logs Source's poller), reconnecting with backoff and, for a Source Type with restarts, carrying on across them. A file Follow polls `stat` and reads what was added, noticing when the file is truncated or rotated: by its identity (device and inode) where the File Source tells one, and otherwise, as over SFTP, by the bytes just before where it had read up to changing. Both can pause, holding back at most the view's "Last N lines" until resumed. A Topic Subscription's Follow (`topic-list.ts`) sends the Messages its Message Source catches in batches, and keeps the latest to open; it pauses likewise, and ends rather than reconnecting when its connection drops.

#### Persistence and secrets

`registry-store`, `environment-store`, `settings-store` and `secret-store` each own one JSON file in `dataDir`, written through `json-file.ts`. The secret store encrypts each value with a `cipher` the host provides (Electron's `safeStorage` on the desktop) or swaps in an entirely different store (VS Code's `SecretStorage` in the extension). Secrets never leave the core: `SourceInfo` only says whether one is set (`secretKeySet`, `passphraseSet`).

### 3. Hosts (`src/main` and `src/extension`)

A host starts the core and connects it to the outside world. There are two, and the core can't tell which one it's running under.

#### Desktop host: the Electron main process (`src/main`)

`index.ts` runs at start-up:

1. Picks the user-data folder (`Ducttapeworks/Polyscope`, or `Polyscope Dev` for a build run from source) and starts the app log.
2. Waits for the login shell's PATH (`login-shell-path.ts`). An app started from a macOS Dock or Linux launcher doesn't get it otherwise, and kubeconfig exec plugins (`aws`, `gke-gcloud-auth-plugin`…) need it.
3. Creates the core, with secrets encrypted by `safeStorage` (the OS keychain, DPAPI, or libsecret/KWallet).
4. Registers IPC handlers (`ipc.ts`) and forwards core events to the window.
5. Creates the `BrowserWindow` with the renderer locked down, and blocks navigation and new windows (`https:` links open in the OS browser).
6. Starts the updater in packaged builds (`updates.ts`, `update-engines.ts`).

Besides the core, the main process owns what needs the OS: native folder and file pickers, the clipboard, the window's theme, updates, and "Copy diagnostics" (the app log with secrets and the home folder redacted by `redact.ts`).

#### VS Code host: the extension host (`src/extension`)

`extension.ts` `activate()` does the same job inside VS Code:

1. Creates the core over the extension's global storage folder, with secrets in VS Code's `SecretStorage` (`secret-storage.ts`).
2. Registers a read-only **`FileSystemProvider`** for the `polyscope://<sourceId>/<path>` scheme (`file-provider.ts`, `polyscope-uri.ts`), so VS Code's own editor can open Source files.
3. Registers the **sidebar webview view** (`sidebar-view.ts`), which shows Polyscope's Sources pane.
4. Opens **viewer webview tabs** (`viewer-tab.ts`) for Follows, Log Streams, Queues, Topic Subscriptions and Large Files, which VS Code's editor can't show (ADR 0005), and for Messages, whose properties it has no place for but a hover.
5. Decorates `polyscope://` tabs with their Environment's colour (`tab-decorations.ts`, `environment-colors.ts`).
6. Highlights the Messages open in VS Code's editor and shows their properties in its hover (`message-documents.ts`).
7. Saves copies of files, log views' lines and Messages where VS Code's Save dialog says, showing each in a progress notification with Cancel (`save-progress.ts`).

Its `open()` function decides where each thing the sidebar asks for goes, depending on `polyscope.ownViewer`:

```mermaid
flowchart LR
  Req["Sidebar: open(kind, source, path)"] --> K{kind}
  K -- file --> L{Large File?}
  L -- no --> Editor["VS Code editor<br/>polyscope:// URI"]
  L -- yes --> OV1{ownViewer on?}
  OV1 -- yes --> Viewer["Polyscope viewer tab<br/>(webview)"]
  OV1 -- no --> Lim{over open-anyway limit?}
  Lim -- no --> Editor
  Lim -- yes --> Refuse["Refuse, offer to turn ownViewer on"]
  K -- "queue, topic or caught Message" --> Viewer
  K -- "log / follow / message" --> OV2{ownViewer on?}
  OV2 -- yes --> Viewer
  OV2 -- "no (log and message only)" --> Editor
```

### 4. Bridge (`src/preload` and `src/extension/bridge`)

The bridge carries calls and events between the UI and its host. The UI only ever sees one interface, **`PolyscopeBridge`** (`src/preload/bridge.ts`), as `window.polyscope`:

- `invokeCore(method, args)`: call any `CoreApi` method.
- Shell helpers: `pickFolder`, `pickFile`, `copyText`, `copyDiagnostics`, `secretStorageIsWeak`, `saveCopy`, `saveLogCopy` and `saveMessageCopy`, which ask where and start saving a copy of a file, of a log view's lines, or of a Message.
- Updates: `appVersion`, `getUpdateStatus`, `checkForUpdates`, `applyUpdate`.
- Subscriptions: `onSettingsChanged`, `onConnectionEvent`, `onFollowEvent`, `onLargeFileEvent`, `onLargeFileSearchEvent`, `onSaveCopyEvent`, `onUpdateStatus`, each returning an unsubscribe function.
- `copy`: `'desktop'` or `'extension'`, for the few places the UI differs.

It has two implementations:

| | Desktop | Extension Copy |
| --- | --- | --- |
| UI side | `src/preload/index.ts`, via `contextBridge` | `src/extension/bridge/webview.ts`, installed by `src/renderer/extension/bridge.ts` |
| Transport | `ipcRenderer.invoke('core', method, args)` / `webContents.send` | `postMessage` with `{ kind: 'call', id, method, args }` / `{ kind: 'reply', id, … }` / `{ kind: 'event', … }` (`protocol.ts`) |
| Host side | `src/main/ipc.ts` | `src/extension/bridge/host.ts` (`serveBridge`) |
| Extras | — | `ExtensionBridge` adds `open`, `retitle`, `openFailed`, `ownViewer`, `openExtensionSettings` |
| Save a copy | `registerSaveCopyIpc` asks with Electron's Save dialog; the renderer shows progress | `HostShell.saveCopy` asks with VS Code's Save dialog and shows progress and Cancel in a VS Code notification (`save-progress.ts`) |

Both host sides call the core through the same function, **`callCore`** (`src/main/core-call.ts`). It checks the method name against `coreMethods`, calls it, and returns a `CoreResult`: `{ ok: true, value }` or `{ ok: false, code, message }`, plus the `hostKey` a HOST_KEY_UNKNOWN failure offers to trust. Errors travel as values because a thrown `Error` loses its `code` crossing IPC. The extension's host side also remembers the Follows and Large Files each webview started, and lets them go when that webview closes.

On the UI side, **`core-client.ts`** wraps `invokeCore` into a typed `core` object implementing `CoreApi & CoreEvents`, turning a failed `CoreResult` back into a thrown `CoreCallError` with its code. **UI code imports `core` from `core-client.ts` and never calls `window.polyscope.invokeCore` itself.**

### 5. UI (`src/renderer`)

A React app with no external state library. State lives in a few hooks and in pure functions that are easy to unit test.

```mermaid
flowchart TB
  App["App.tsx"]
  App --> SP["SourcesPane / Sidebar / SourceTree<br/>Sources, tree, dialogs"]
  App --> Tabs["Tabs"]
  App --> TV["TabView → Viewer / LargeFileViewer<br/>+ FileToolbar / LogToolbar"]
  App --> SB["StatusBar"]

  subgraph Hooks["State hooks (components/use-*.ts)"]
    US["use-sources<br/>Sources, Environments, connections, settings"]
    UT["use-tabs<br/>open tabs, opening, Follows, Large Files"]
    USet["use-settings"]
    UU["use-update-status"]
    UF["use-toolbar-fold<br/>which log toolbar controls fold into its … menu"]
  end

  subgraph Pure["Pure view-model logic (unit tested)"]
    WS["workspace.ts<br/>tabs as an immutable Workspace"]
    FF["follow-feed.ts<br/>routes FollowEvents to their tab"]
    TN["tree-navigation.ts"]
    LH["log-level.ts, log-entries.ts, line-highlights.ts, log-lines.ts"]
    SR["search-results.ts"]
    TF["toolbar-fold.ts<br/>what fits a toolbar's room"]
  end

  SP --> US
  Tabs --> UT
  TV --> UT
  TV --> UF
  UF --> TF
  UT --> WS
  UT --> FF
  US --> CC["core-client.ts → window.polyscope"]
  UT --> CC
```

Key pieces:

- **`App.tsx`**: the desktop layout: sidebar, a tab strip and viewer per Pane, and status bar, plus app-wide keyboard shortcuts. Focusing a Pane, or pressing in it, makes it the active Pane. Only the active Pane's `Tabs` takes the tab shortcuts. A tab dragged between `Tabs` carries its key; each `Tabs` takes drops only from another's. A `PaneDivider` between two Panes resizes, resets and flips them, through `resizePanes`, `resetPaneSizes` and `flipLayout`. It stops at each Pane's minimum, which the CSS also keeps as the window is resized.
- **`components/use-sources.ts`**: the Sources, Environments, settings and each Source's connection state, mirrored from the core. Owns connect/disconnect and the dialogs' open state.
- **`components/use-tabs.ts`** + **`workspace.ts`**: the open tabs. `workspace.ts` holds the tab state as an immutable `Workspace` (its Panes, each with its tabs and active tab, plus the active Pane and the Layout) and pure functions over it (`openTab`, `openToSide`, `moveTab`, `closeTab`, `pinTab`, `flipLayout`, `endFollow`…). Each Pane has an `id`, which keys its components so its editor and Follows survive the Panes before it closing. `use-tabs.ts` does the side effects: calling the core to open files and logs, and stopping a Follow or closing a Large File once no tab shows it. Tabs live only in memory and are never saved.
- **`follow-feed.ts`**: one subscription to `onFollowEvent`, routing each update to the tab that owns its `followId`. It queues updates that arrive before the tab has attached.
- **`source-types.tsx`**: the UI's per-Source-Type registry (`SourceTypeUi`): label, icon, blank settings, dialog fields, and how to show a path. The UI-side counterpart of the core's Source Type implementations.
- **`monaco.ts`**: Monaco's set-up: language workers, themes, the log-highlighting language, whose tokens `line-highlights.ts` gives line by line, as it gives the Large File Viewer's pieces.
- **`log-level.ts`**: a line's Log Level, as popular loggers write it: from a level field (JSON or logfmt, pino's numbers, Serilog's CLEF), klog's header, or the first level word in the first 100 characters of the line's own text, a lower- or title-case one only where it's set apart (`[info]`, `|Warn|`, `fail:`, an Event's `[Normal]`).
- **`log-entries.ts`**: a log's lines grouped into Log Entries, and which of them a Level Filter shows, numbered as in the whole log, as lines are added by a Follow, read further back, or dropped to keep within "Last N lines".
- **`Viewer.tsx`** (Monaco, for normal files and logs; a log's model holds only the lines its Level Filter shows, so search, copying and Save a copy see what's shown, and its gutter numbers them from `log-entries.ts`) and **`LargeFileViewer.tsx`** (a virtualized, paged list that asks the core for lines as you scroll).
- **`i18n/`**: every user-visible string is in `i18n/en.ts` and read with `t('key', { vars })`. Error codes map to messages as `error.<CODE>`.
- **`styles/app.css`**: one stylesheet, themed by CSS custom properties. In the Extension Copy, `webview.css` maps them to VS Code's theme colours.

**Reuse in the Extension Copy.** `src/renderer/extension/sidebar.tsx` mounts the same `SourcesPane` with `useSources`. `viewer.tsx` mounts the same `TabView` with `useTabs` for a single tab, in a single Pane. The tree offers **Open to the Side** only when given `onOpenToSide`, which the desktop alone passes. Only the entry points differ, which is why components take callbacks such as `onOpenFile` rather than opening tabs themselves: on the desktop they open a tab, in VS Code they ask the extension host to.

## How the layers interact

### Request/response: connecting a Source and opening a file

```mermaid
sequenceDiagram
  autonumber
  participant UI as Renderer (SourceTree, use-tabs)
  participant CC as core-client.ts
  participant BR as Preload (window.polyscope)
  participant IPC as main/ipc.ts + callCore
  participant Core as core.ts
  participant FS as FileSource (e.g. S3)

  UI->>CC: core.connect(sourceId)
  CC->>BR: invokeCore('connect', [sourceId])
  BR->>IPC: ipcRenderer.invoke('core', 'connect', [sourceId])
  IPC->>Core: core.connect(sourceId)
  Core->>FS: create backend, listChildren('')
  FS-->>Core: entries
  Core-->>IPC: TreeNode[]
  IPC-->>BR: { ok: true, value: TreeNode[] }
  BR-->>CC: CoreResult
  CC-->>UI: TreeNode[] (or throws CoreCallError)

  UI->>CC: core.openFile(sourceId, 'logs/app.log')
  CC->>Core: (same path through the bridge)
  Core->>FS: stat, read(first bytes), detect encoding
  alt under the Large File threshold
    Core->>FS: read(whole file)
    Core-->>UI: { view: 'editor', content, encoding, language }
  else Large File
    Core->>FS: read(last 256 KB)
    Core-->>UI: { view: 'large', largeFileId, lastLines }
    Note over Core,FS: Caching carries on in the background
  end
```

In the Extension Copy, steps 2–4 go through `postMessage` and `serveBridge` instead, and everything else is the same.

### Push: Follows and other events

Long-running work is started by a call and then reports through events. The call returns an id, and events carry it:

```mermaid
sequenceDiagram
  participant Tab as Log tab (use-tabs + follow-feed)
  participant Core as core.ts
  participant LF as log-follow.ts
  participant K8s as Kubernetes API

  Tab->>Core: followLog(sourceId, path)
  Core->>K8s: read the last N lines
  Core->>LF: startFollow(...)
  LF->>K8s: stream the log (follow=true)
  Core-->>Tab: FollowedLog { followId, content }
  loop as lines arrive
    K8s-->>LF: text
    LF-->>Core: emit({ kind: 'lines', ... })
    Core-->>Tab: FollowEvent { followId, ... } via onFollowEvent
  end
  Tab->>Core: pauseFollow / resumeFollow / stopFollow(followId)
```

The same pattern covers Large Files (`openFile` → `largeFileId` → `LargeFileEvent` caching progress) and Large File search (`searchLargeFile` → `searchId` → `LargeFileSearchEvent` matches). On the desktop, `forwardCoreEvents` in `ipc.ts` sends every core event to the window. In the extension, `serveBridge` sends them to each webview.

**Clean-up rule:** whoever starts a Follow, opens a Large File or Follows a Topic Subscription must stop or close it, a topic's list of caught Messages (`closeTopicList`) included. `use-tabs` does this when the last tab showing one closes. `serveBridge` does it when a webview goes away. Disconnecting a Source stops all its activity in the core.

### Dependency rules

| Layer | May import | Must not import |
| --- | --- | --- |
| `src/shared` | Nothing outside itself | Node, DOM, Electron, VS Code, React |
| `src/main/core` | `src/shared`, Node, SDKs (AWS, Kubernetes) | Electron, `vscode`, renderer code |
| `src/main` (outside `core`) | Core, shared, Electron | `vscode`, renderer components |
| `src/extension` | Core, shared, `vscode`, a few framework-free renderer helpers (`i18n`, `environments.ts`, `message-properties.ts`, `source-target.ts`) | Electron, React components |
| `src/preload` | Shared, Electron's `contextBridge`/`ipcRenderer` | Core |
| `src/renderer` | Shared, `core-client.ts`, React, Monaco | Core, Node, Electron, `vscode` |

The three `tsconfig.*.json` projects enforce most of this: `tsconfig.web.json` (renderer, DOM types, no Node), `tsconfig.node.json` (main, preload, core) and `tsconfig.extension.json` (extension host, with `vscode` types). `npm run typecheck` checks all three.

## State and persistence

| State | Owner | Where it lives | Survives restart? |
| --- | --- | --- | --- |
| Sources and group order | Core (`registry-store`) | `sources.json` in the data folder | Yes |
| Environments | Core (`environment-store`) | `environments.json` | Yes |
| Settings | Core (`settings-store`) | `settings.json` | Yes |
| Secrets (S3 and CloudWatch Logs secret keys, Azure Blob Storage connection strings and SASs, SSH key passphrases and passwords, IBM MQ and Solace passwords and client certificate passphrases) | Core (`secret-store`) | `secrets.json`, encrypted with `safeStorage`; VS Code `SecretStorage` in the extension | Yes |
| Large File cache | Core (`large-file-cache`) | `large-file-cache/` in the data folder, LRU-capped by `cacheSizeCap` | Yes (reused if the file hasn't changed) |
| App log | Host (`app-log.ts`) | `logs/` in the data folder | Yes, rotated |
| Connections, Follows, open Large Files, caught Messages | Core, in memory | — | No: every Source starts Disconnected |
| Tabs, tree expansion, selection | Renderer, in memory | — | No (VS Code restores its own editor tabs) |
| Sidebar width | Renderer | `localStorage` | Yes |

The data folder is `Ducttapeworks/Polyscope` in the OS's app-data folder for installed and portable copies, `Ducttapeworks/Polyscope Dev` for builds run from source, and the extension's global storage folder for the Extension Copy. See [Development](development.md).

**The core is the single source of truth.** The renderer holds copies, refreshes them after changing something (`reloadSources`), and listens for `onSettingsChanged`. It never writes these files itself.

## Errors

1. A backend fails, e.g. S3 returns 403 or a pod is gone.
2. The backend implementation maps it to a `CoreError` with a `CoreErrorCode` (`PERMISSION_DENIED`, `POD_GONE`, `CREDENTIALS_UNAVAILABLE`…). Helpers such as `kubernetes-api.ts`'s `asCoreError` and `network-errors.ts` do the mapping.
3. `callCore` catches it and returns `{ ok: false, code, message }`, logging a warning (or an error, for anything that isn't a `CoreError`).
4. `core-client.ts` throws a `CoreCallError` with the same code.
5. The UI shows `describeError(error)`, the `error.<CODE>` message from `i18n/en.ts` with the raw message filled in.

Failures *inside* a tree are data, not exceptions: `expand` returns an `ErrorNode` in place of children, so one unreadable folder doesn't break the tree. A new failure mode needs a new code in `CoreErrorCode` and an `error.<CODE>` message in `en.ts`.

## Security model

- **Read-only.** No `FileSource`, `LogSource` or `MessageSource` method writes. The Kubernetes Files shell scripts only read (`stat`, `dd`, `ls`-like loops).
- **A locked-down renderer.** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. Navigation and pop-ups are blocked. The renderer can only call what `window.polyscope` exposes, and the core validates every argument it gets.
- **Secrets stay in the core**, encrypted at rest by the OS. On Linux without a keyring, `safeStorage` falls back to obfuscation, and the UI warns about it (`secretStorageIsWeak`).
- **Webview Content Security Policy.** The extension's webviews load only their own bundle, with a nonce (`webview-page.ts`).
- **No telemetry.** The app log is only read back by "Copy diagnostics", which redacts secrets and the home folder path first. See [Privacy](privacy.md).
- **Credentials work as the user's tools do.** Kubernetes uses the kubeconfig (including exec plugins, hence loading the login shell's PATH). S3 and CloudWatch Logs use typed keys or AWS profiles, Azure Blob Storage a connection string, a SAS or Azure's default credentials, Docker Logs the Docker CLI's contexts, IBM MQ and Solace a password or a client certificate, and SSH `~/.ssh/config`, `known_hosts` and the SSH agent, never writing to any of them. Proxies and custom CAs are configured per Source or come from the environment.

## Build, packaging and distribution

```mermaid
flowchart LR
  subgraph Src["src/"]
    M["main + core"]
    P["preload"]
    R["renderer"]
    E["extension + core"]
    RE["renderer/extension"]
  end
  M -- electron-vite --> OM["out/main"]
  P -- electron-vite --> OP["out/preload"]
  R -- electron-vite --> OR["out/renderer"]
  OM & OP & OR -- electron-builder --> Dist["dist/<br/>exe · portable · zip · dmg · AppImage · deb · rpm"]
  E -- "vite (build-extension.mts)" --> ED["extension/dist/extension.js"]
  RE -- "vite (build-extension.mts)" --> EW["extension/dist/webview/"]
  ED & EW -- vsce --> VSIX["polyscope-&lt;version&gt;.vsix"]
  Dist --> GH["GitHub Releases"]
  VSIX --> GH
  VSIX --> Mkt["VS Code Marketplace · Open VSX"]
```

- **The desktop app**: `npm run build` (electron-vite) produces `out/`, and `npm run dist` (electron-builder) packages it. `electron.vite.config.ts` gives each of main, preload and renderer its own Vite build, sharing the `@shared` alias.
- **The packaging guard**: `solclientjs` is a dev dependency, for the tests, and its licence keeps it out of anything shipped (ADR 0013). After either build, `scripts/check-bundles.mts` fails it if a bundle holds the library, or the app depends on it.
- **The extension**: `scripts/build-extension.mts` bundles the extension host into one CommonJS file (the `.vsix` ships no `node_modules`) and the two webview pages into `extension/dist/webview`. The `.vsix` always takes the app's version.
- **Releases**: pushing a `v*` tag runs `.github/workflows/release.yml`, which builds every platform's installers and the `.vsix`, publishes them to GitHub Releases, then publishes the `.vsix` to Open VSX and (for releases, not pre-releases) the VS Code Marketplace. Installed copies update from GitHub Releases. See [Development → Releasing](development.md#releasing).

## Testing

| Level | Tool | Where | What it covers |
| --- | --- | --- | --- |
| Unit | Vitest | `src/**/*.test.ts` beside the code | Pure logic: `workspace.ts`, `follow-feed`, line highlighting, redaction, update decisions, pod status… |
| Core integration | Vitest | `src/main/core/*.test.ts` | The core through `createCore()`, against a temp folder. Fake time and fake backends where needed |
| Backend contract | Vitest | `file-source-contract.ts`, `log-source-contract.ts`, `message-source-contract.ts` | The same suite run against every `FileSource`/`LogSource`/`MessageSource` implementation |
| Real backends | Vitest | `s3-*.test.ts`, `azure-blob-*.test.ts`, `kubernetes-*.test.ts`, `ssh-*.test.ts`, `docker-*.test.ts`, `journal-*.test.ts`, `systemd-journal-*.test.ts`, `ibm-mq-*.test.ts`, `solace-*.test.ts` | Against RustFS, Azurite, kind, OpenSSH's `sshd`, the runner's Docker engine and its systemd journal, IBM's MQ developer image and Solace's PubSub+ Standard image in CI. Skipped unless `POLYSCOPE_TEST_*` variables are set; the SSH, Docker, journal, IBM MQ and Solace tests run against in-process stand-ins then, and CloudWatch Logs' always do |
| Desktop end-to-end | Playwright (Electron) | `tests/smoke/` | Drives the built app |
| Extension end-to-end | `@vscode/test-electron` | `tests/extension/` | Drives a real VS Code, in both `ownViewer` modes, and again after a simulated reload |

Because the core has no Electron dependency, most behaviour is tested by calling `createCore()` directly in Node. That's the fastest place to test it and where a new test usually belongs. `kubernetes-test-api-server.ts`, `ssh-test-server.ts`, `docker-test-engine.ts`, `cloudwatch-test-endpoint.ts`, `journal-test-host.ts`, `mqweb-test-server.ts`, `semp-test-server.ts`, `solclient-test-package.ts` and `test-network.ts` provide local stand-ins where a real backend isn't needed.

## Where does it go?

| You want to… | Put it in |
| --- | --- |
| Add or change something the UI asks the core to do | A method on `CoreApi` + `coreMethods` (`src/shared/core-api.ts`), its implementation in `core.ts`, a wrapper in `core-client.ts` |
| Push something new from the core to the UI | `CoreEvents` (shared), the core, `forwardCoreEvents` (`ipc.ts`), `PolyscopeBridge` + preload, and `BridgeEvents` + `host.ts`/`webview.ts` for the extension |
| Support a new kind of backend | A `FileSource`, `LogSource` or `MessageSource` implementation in `src/main/core` (see below) |
| Change how files are decoded, decompressed or detected | `src/main/core/file-content.ts` |
| Change Large File paging, caching or search | `large-file*.ts`, `line-index.ts` |
| Change Follow behaviour | `log-follow.ts` (Log Streams), `file-follow.ts` (files), `topic-list.ts` (Topic Subscriptions) |
| Add a setting | `src/shared/settings.ts` (type, default, validation), then `SettingsDialog.tsx` and `en.ts` |
| Add a UI string | `src/renderer/src/i18n/en.ts`, used through `t()` |
| Add a new error | `CoreErrorCode` in `core-api.ts` + `error.<CODE>` in `en.ts` |
| Change tab behaviour | `workspace.ts` (pure state, tested in `workspace.test.ts`) and `use-tabs.ts` (side effects) |
| Change a dialog's fields for a Source Type | `source-types.tsx` |
| Use an OS feature (dialogs, clipboard, window) | `src/main/ipc.ts` + `PolyscopeBridge`, and an equivalent in `HostShell` for the extension |
| Change how VS Code opens things | `src/extension/extension.ts` (`open`), `file-provider.ts`, `viewer-tab.ts`, `message-documents.ts` |
| Change updates | `src/main/updates.ts` (decisions, tested), `update-engines.ts` (electron-updater / GitHub API) |
| Explain a domain term | `GLOSSARY.md` |
| Record an architectural decision | A new ADR in `docs/adr/` |

## Adding a Source Type

This is the most common way the architecture grows, and it touches every layer:

1. **Shared contract** (`src/shared/core-api.ts`): add the id to `SourceTypeId` and `sourceTypeIds`, a `New…Source` input type to the `NewSource` union, a `…SourceInfo` to `SourceInfo`, and any new error codes. Add it to `followableSourceTypes` if its files grow.
2. **Backend** (`src/main/core/<name>-file-source.ts`, `-log-source.ts` or `-message-source.ts`): implement `FileSource`, `LogSource` or `MessageSource`, throwing `CoreError`s. Run the contract suite against it in a `*.test.ts`.
3. **Core façade** (`core.ts`): validate and normalise its settings (`targetOf`, `validate`, `withDefaults`), build its backend in `open()`, and keep any secret in the secret store.
4. **Persistence** (`registry-store.ts`): make sure saved Sources of the new type load (and migrate, if the format changes).
5. **UI** (`src/renderer/src/source-types.tsx`): add a `SourceTypeUi` entry with its label, icon, blank settings, `Fields` component and `fullPath`. Add its strings and error messages to `en.ts`.
6. **Extension**: usually nothing, since it reuses the core and UI. Check `tests/extension/suite.ts` if the new type behaves differently in VS Code's editor.
7. **Docs**: add it to `GLOSSARY.md` if it brings new terms, and to the user docs (`docs/sources.md`, `README.md`).
