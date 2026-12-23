# Polyscope

A cross-platform desktop viewer for browsing and reading files and logs from many backends in one editor-like interface.

## Language

### Sources

**Source Type**:
A kind of backend Polyscope can read from (e.g. Local Filesystem, S3-compatible Storage, Kubernetes Files, Kubernetes Logs). New Source Types are added over time.
_Avoid_: provider, connector, backend

**Source**:
One configured, user-named instance of a **Source Type**, holding its settings (and references to its secrets).
_Avoid_: connection, mount, profile

**Disconnected / Connected / Error**:
The state of a **Source**. Every **Source** starts **Disconnected** when the app launches; no tabs, **Panes** or views are restored from a previous session, except the editor tabs an **Extension Copy**'s editor restores, which connect their **Source**. Expanding a **Disconnected** **Source** connects it; failing to connect puts it in **Error**. Disconnecting stops all **Follows** but leaves its tabs open. A **Connected** **Source** whose connection drops by itself (an SSH Files **Source**'s, a Docker Logs **Source**'s on an `ssh://` context, or a systemd Journal **Source**'s on a host) stays **Connected**: its **Follows** end saying so, and the next browse or read connects it again, putting it in **Error** if that fails.

**Environment**:
An optional, user-defined label (name + colour) attached to a **Source** to show what kind of system it points at (defaults: prod, staging, qa, dev). Shown on the **Source**, its tabs, and the status bar.
_Avoid_: tag, stage, tier

**Protected Environment**:
An **Environment** flagged as needing extra care (e.g. prod).

**File Source**:
A **Source** whose content is a browsable hierarchy of folders and files.

**Log Source**:
A **Source** whose content is a hierarchy of groups ending in **Log Streams**; a **Log Stream** may have children of its own too (a CloudWatch log group). What the groups are depends on its **Source Type**.

**Message Source**:
A **Source** whose content is a broker's queues and topics, whose **Messages** can be **Peeked** or watched as they arrive.
_Avoid_: broker source, queue source

**Log Stream**:
The log output of one thing that logs (a container, a systemd unit, a CloudWatch log stream), or the **Events** of a Kubernetes namespace, **Workload** or pod, viewable as a snapshot or live-followed.

### Kubernetes

**Workload**:
A Kubernetes object with a pod template that owns pods (Deployment, StatefulSet, DaemonSet, Job, CronJob). Browsed within the single namespace fixed on the **Source**.

**Previous Log**:
The **Log Stream** of a container's prior (crashed or restarted) instance, available only when the container has restarted. Viewed by switching a container's log view to it, not as a node of its own in the tree; it can't be **Followed**.

**Pod Status**:
The health of a pod as shown in the tree: its phase or failure reason (Running, Pending, CrashLoopBackOff, OOMKilled…) plus its restart count when greater than zero.

**Event**:
A record the cluster keeps, for a short while, of something that happened to an object in the namespace (a pod scheduled, an image failing to pull, a probe failing): its type (Normal or Warning), reason and message, and how many times it has happened. Something happening again counts on the same **Event**, not a new one.
_Avoid_: k8s event, warning (Warning is one type of **Event**)

**Ready Count**:
How many of a **Workload**'s pods are ready out of how many are desired (e.g. `2/3`). Deployments, StatefulSets and DaemonSets have one; Jobs and CronJobs run to completion, so have none.

### Docker

**Standalone**:
The group in a Docker Logs **Source**'s tree holding the containers not started by Docker Compose; the rest are grouped by Compose project, then service.

**Container Status**:
The health of a Docker container as shown in the tree: running, exited (with its exit code, or OOMKilled), restarting, paused, dead, unhealthy (its healthcheck failing) or starting (its healthcheck yet to pass), and created or removing on the way in or out, plus its restart count when greater than zero. The Docker counterpart of **Pod Status**.

### Messaging

**Message**:
One message on a broker: its payload together with its headers and properties (its ID, correlation ID, priority, expiry, user properties…). Not a line: a **Message**'s payload may span many lines, or be binary.
_Avoid_: event, record, entry (a log has **Log Entries**)

**Queue**:
A place on a broker where **Messages** wait, in order, until something takes them; its depth is how many are waiting. A broker's own system queues, and temporary ones that go when their client does, aren't shown, but for the broker's default **Dead-letter Queue**.

**Dead-letter Queue**:
A **Queue** a broker moves **Messages** to when they can't be delivered or have failed too often. Shown among the other **Queues**, marked as one.
_Avoid_: DLQ (in the UI), poison queue, backout queue

**Topic Subscription**:
A topic, or a pattern of topics with wildcards, whose **Messages** a **Message Source** can **Follow**. Saved on the **Source** to show in its tree, or made for one time only. Only **Messages** published while it is **Followed** are seen: a topic keeps no history to **Peek**.
_Avoid_: topic (a single topic is one kind of **Topic Subscription**), filter, watch

**Peek**:
Reading the **Messages** waiting on a queue without taking them: none is consumed, acknowledged, removed, moved or put back, and nothing Polyscope made is left on the broker once it disconnects. A broker that can only read a **Message** by taking it can't be **Peeked**, and so isn't a **Message Source** type.
_Avoid_: browse (browsing is moving through a **Source**'s tree), get, receive, consume

### Viewing

**Follow**:
Continuously appending new content to an open view as it is produced (live **Log Streams**, growing files on Local, Kubernetes Files and SSH Files **Sources**, or the **Messages** published to a **Topic Subscription**). Not applicable to S3 or Azure Blob objects, nor to **Queues**, whose **Messages** are Peeked as they stand.
_Avoid_: tail, watch, subscribe, stream (as a verb)

**Since**:
How far back a log view's lines go: only those logged since a time, a while ago or a date and time typed in, still capped by **Last N lines**. Offered only by a **Log Source** type that can read from a time; not remembered per **Source**, as **Last N lines** is: each new tab starts at any time.
_Avoid_: time window, time range, from

**Log Level**:
How serious a log line is: error, warning, info or debug. A line has at most one, found in its opening words or in a level field, whatever logger's wording it is written in; a level word later in the line's message is not its **Log Level**.
_Avoid_: severity, priority

**Log Entry**:
A line with a **Log Level** together with the lines after it that have none (a stack trace, the rest of a multi-line message), up to the next line with a **Log Level** or one of Polyscope's own marks. Its **Log Level** is its first line's. Lines before a log's first **Log Level**, marks, and the lines after a mark up to the next **Log Level**, belong to no **Log Entry**.
_Avoid_: message, record, event

**Level Filter**:
Which **Log Levels** a log view shows, chosen per tab: each tab starts showing all four. It hides whole **Log Entries**, never lines belonging to none, and applies only to the lines already fetched, never to what is fetched: **Last N lines** and **Since** count lines regardless of it.
_Avoid_: severity filter

**Large File**:
A file above the size threshold (default 50 MB), opened in the **Large File Viewer** instead of the full editor.

**Large File Viewer**:
A read-only, end-first, paged viewer for **Large Files**, with backend-side search and minimal highlighting.

**Pane**:
One of the areas the desktop app's viewer is split into, each with its own tabs and preview tab. A file, **Log Stream** or **Message** on a **Queue** is open in at most one tab across both **Panes** (a **Message** caught by a **Followed** **Topic Subscription** opens a new tab each time); a **Pane** closes when its last tab leaves it. The **Pane** last focused is the active one: what's opened from the tree opens there, and the status bar describes its active tab.
_Avoid_: split, editor group, group (a **Log Source**'s tree has groups)

**Layout**:
How the viewer's **Panes** are arranged and sized: one **Pane** alone, or two side by side (the default) or one above the other, with the share of the room each gets (50/50 to start). Each **Layout** holds a fixed number of **Panes**; when a **Pane** closes, the **Layout** shrinks to fit those left. Never restored on the next launch.
_Avoid_: split, arrangement

### Distribution

**Installed Copy**:
Polyscope set up from an installer or package (the Windows installer, `.deb`, `.rpm`, or the AppImage), and so able to update itself where the platform allows. Copies are told apart by how they update, not by how they arrive: the AppImage runs without installing but is an **Installed Copy**.

**Portable Copy**:
Polyscope run straight from a download on Windows (the portable `.exe` or the `.zip`), without installing it. It shares an **Installed Copy**'s **Sources** and settings, and is offered updates as a download.
_Avoid_: standalone (ADR 0001 uses it for "a desktop app rather than a VS Code extension")

**Extension Copy**:
Polyscope running inside VS Code (or a compatible editor) as an extension, and so updated by the editor's marketplace rather than by itself. It keeps its own **Sources** and settings, apart from those of Installed and Portable Copies.
_Avoid_: plugin

## Relationships

- A **Source** is an instance of exactly one **Source Type**
- A **Source** has zero or one **Environment**; an **Environment** is shared by many **Sources**
- Every **Source Type** is a **File Source** type, a **Log Source** type or a **Message Source** type
- A Solace **Message Source** covers one Message VPN; an IBM MQ **Message Source** covers one queue manager
- A **Queue**'s **Messages** are shown in delivery order (the order the broker would hand them out, so a higher priority may come before an older one), the first few at a time, as they stood when Peeked; a **Followed** **Topic Subscription**'s newest last, the latest few kept. Each **Message** opens in a tab of its own
- A Kubernetes Files **Source** targets exactly one **Workload** and one path; it shows each of that **Workload**'s pods as a separate folder (per-pod volumes differ) only when there are several, with a container level only when the pod has several containers
- A Kubernetes Logs **Source** covers every **Workload** in its namespace
- In both Kubernetes **Source Types**, a Job, pod or container level with exactly one child folds into its parent: a **Workload** with one pod of one container opens its **Log Stream** directly. The folded level's details (e.g. **Pod Status**) move to the row that stands in for it; in Kubernetes Files a folded pod's details go only in its **Source**'s tooltip
- Kubernetes Files and Kubernetes Logs are separate **Source Types**, even though both point at a cluster
- In Kubernetes Logs, a container's **Log Stream** belongs to one container of one pod of one **Workload**
- A Kubernetes Logs **Source** has one **Log Stream** of every **Event** in its namespace. A **Workload**'s **Events** (with those of everything it owns or owned, pods since deleted included) and a pod's are opened from their rows, not nodes of their own; a container's log view can switch to its pod's **Events**, as it does to its **Previous Log**
- **Previous Log**, **Events**, **Pod Status** and **Ready Count** belong to Kubernetes Logs; other **Log Source** types needn't have them
- A **Log Source** type declares which of **Previous Log**, restarts, per-node status (**Pod Status**, **Container Status**) and **Since** it offers; the log view and the tree show only those

## Flagged ambiguities

- "source" was used for both the kind of backend and a configured instance — resolved: **Source Type** vs **Source**.
