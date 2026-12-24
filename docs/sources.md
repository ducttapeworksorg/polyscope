# Sources

A **Source** is one place Polyscope reads from: a folder, a folder on a server, a bucket, a blob container, a Workload's files, a namespace's logs, a Docker engine's container logs, an AWS region's CloudWatch logs, a Linux host's systemd journal, or the Queues of a queue manager or a Message VPN. You configure each one once, give it a name, and it stays in the sidebar, grouped by its Source Type.

To add one, choose **+** next to **Sources** at the top of the sidebar, pick a **Source Type**, and fill in the rest. **Test connection** checks the settings without saving anything.

## Connecting

Every Source starts **disconnected** when Polyscope opens. Expanding it connects it. If it can't connect, the Source shows why, with a **Retry** button. Tabs aren't restored from one launch to the next, so each session starts clean.

Point at a Source's row to see its actions:

- **Refresh** lists it again. Right-click any folder or Workload to refresh just that part of the tree.
- **Disconnect** stops every live Follow of the Source but leaves its tabs open, with a **Reconnect** button.
- **Edit…**, **Duplicate** and **Delete…**. Deleting a Source forgets its settings and any secrets stored for it. What it points at is never touched.

Drag a Source to reorder it within its group. Click a group's header to collapse or expand it; a collapsed group still shows how many Sources it holds, and stays collapsed the next time you open Polyscope. The first of the icons at the top right of the sidebar shows or hides file sizes and modified times.

### Proxy environment variables

S3-compatible Storage, Azure Blob Storage, CloudWatch Logs, IBM MQ and Solace PubSub+ Sources with no **Proxy** of their own, and Kubernetes Sources whose kubeconfig names no `proxy-url`, take the proxy from the environment, the way `kubectl` does:

- `HTTPS_PROXY` for an `https` address, `HTTP_PROXY` for an `http` one. Each is read before its lowercase spelling (`https_proxy`, `http_proxy`), and a blank one counts as unset.
- `NO_PROXY` (or else `no_proxy`) lists the hosts reached directly, separated by commas: `*` for every host, a domain for it and its subdomains (`corp`), a domain starting with `.` or `*.` for its subdomains only (`.corp`), an address or a range of them (`10.0.0.0/8`), any of them with a port (`kube.corp:6443`).
- This machine (`localhost`, `127.0.0.0/8`, `::1`) is always reached directly.
- `ALL_PROXY` is ignored.
- A managed identity's endpoint, for [Azure CLI sign-in](#azure-blob-storage), is always reached directly: Azure's instance metadata service (`169.254.169.254`) and wherever `IDENTITY_ENDPOINT` or `MSI_ENDPOINT` point.

The messaging address of a Solace PubSub+ Source is always reached directly.

The choice is made for each request, by its host and as the variables are then. A Source's own **Proxy** takes every request instead, `NO_PROXY` or not. Docker Logs, SSH Files and the systemd Journal don't use a proxy.

## Local Filesystem

A folder on this machine or, on Windows, a UNC share (`\\server\share\logs`).

- **Root path**: the folder to browse. **Browse…** picks it.
- **Show hidden files**: dotfiles, and files marked hidden on Windows.

In VS Code, a UNC share's server has to be in the `security.allowedUNCHosts` setting (as `"server"`, without backslashes), or VS Code blocks it. Restart VS Code after adding it. Setting `security.restrictUNCAccess` to `false` allows every server, but turns off that VS Code protection.

Files that are still growing can be **followed** live. Polyscope notices when a followed file is truncated or rotated and carries on from the new file's start.

## SSH Files

A folder on a server, read over SFTP: an app's logs under `/var/log` or `/opt/app/logs` on a VM, say. Polyscope uses its own SSH client, not your `ssh` command, and needs nothing on the server but its SFTP subsystem, which OpenSSH's `sshd` turns on by default.

- **Host**: the server's host name or address, or a `Host` alias from your `~/.ssh/config`. The field suggests the aliases there.
- **Port**: 22 unless you or your SSH config say otherwise.
- **User**: who to sign in as. Leave it blank to use the `User` from your SSH config.
- **Path**: the absolute path of the folder to browse, like `/var/log`.
- **Sign in with**:
  - **SSH agent**: the keys in your SSH agent. Polyscope asks the agent at `SSH_AUTH_SOCK`, and on Windows also Pageant and then the OpenSSH Authentication Agent (whose pipe 1Password's agent answers on too). Your private keys never leave the agent.
  - **Key file**: a private key file, chosen with **Browse…**. Leave it blank to use the `IdentityFile` from your SSH config. If the key is encrypted, enter its **Passphrase**.
  - **Password**: for servers that allow only passwords.

  Passphrases and passwords are stored encrypted by your operating system's secure storage (see [Privacy](privacy.md) for Linux without a keyring). **Edit…** keeps a stored one unless you type a new one, and **Duplicate** copies it.

Each Source keeps one SSH connection open while it's connected, shared by all its tabs and Follows. If the connection drops, say while your laptop slept, the next thing you browse or read reconnects it. **Disconnect** closes it.

![An SSH Files Source on a server's /var/log, with its nginx logs open](images/ssh-files.png)

### What Polyscope reads from your SSH config

Polyscope reads `~/.ssh/config`, and the files it `Include`s, the way `ssh` does: the first value found for a host wins, and `Host` patterns can use `*`, `?` and `!`. It uses only these options:

- `HostName`, `User`, `Port` and `IdentityFile`;
- `ProxyJump`, to reach a server through one or more bastions. Each bastion is signed in to the same way as the server, and its host key is checked too.

It ignores every other option, and skips `Match` blocks (other than `Match all`) along with everything in them. A host that needs `ProxyCommand` gets an error naming it, as Polyscope can't run one. Polyscope never writes to your SSH config or anything else in `~/.ssh`.

### Host keys

Polyscope checks every server's host key before signing in, as `ssh` does:

- A key in your `~/.ssh/known_hosts` (hashed entries included) is trusted without asking, so servers you already use just work.
- A server Polyscope hasn't seen before shows its key's type and SHA-256 fingerprint. **Test connection** offers **Trust and test again**; expanding the Source offers **Trust host key…**. Check the fingerprint with the server's administrator before you trust it.
- A server whose key isn't the one known for it is refused, with no way to carry on: someone may be impersonating it. If the key changed for a good reason, say the server was rebuilt, remove its old key from `known_hosts` (`ssh-keygen -R host`).

The keys you trust in Polyscope are kept in Polyscope's own data folder, never added to your `known_hosts`. Deleting the last Source on a server forgets the key you trusted for it; keys trusted for bastions are kept.

### Following and permissions

Files on an SSH Files Source open, page and search like a Local Filesystem Source's, Large Files included: a multi-gigabyte log shows its end straight away, then is cached on this computer in the background for paging and search (see [Large Files](reading.md#large-files)). Growing files can be **followed**, and a followed file that's truncated or rotated is picked up from the new file's start. If the connection drops while following, the tab says so and the Follow stops.

Polyscope reads files as the user it signs in as, without `sudo`. Most logs under `/var/log` are readable only by `root` and the `adm` group, so a file you can't read says so. Adding your SSH user to `adm` (`sudo usermod -aG adm <user>`, then **Disconnect** the Source and expand it again, so it signs in afresh) lets it read most of them.

## S3-compatible Storage

A bucket on AWS S3, [Google Cloud Storage](#google-cloud-storage), MinIO, Ceph, or any other S3-compatible store.

- **Host**: the store's address, like `https://minio.internal:9000`. Leave it blank for AWS.
- **Bucket**, and an optional **Prefix** to browse only the keys under it, like `logs/app`.
- **Region**, and **Path-style addressing**, which MinIO and most self-hosted stores need. It's on for new Sources.
- **Sign in with**:
  - **Access keys**: an access key and secret key. The secret key is stored encrypted by your operating system's secure storage (see [Privacy](privacy.md) for Linux without a keyring).
  - **AWS profile**: a profile from your AWS config and credentials files, or the default credential chain. An SSO profile needs you to have run `aws sso login` recently.
- **CA bundle**: a PEM file of extra CA certificates to trust, for stores with a private CA.
- **Verify TLS certificates**: turn it off only when you must. The Source shows a **TLS** warning while it's off.
- **Proxy**: like `http://proxy.corp:3128`. Otherwise the [proxy environment variables](#proxy-environment-variables) apply.

S3 objects don't grow, so they can't be followed.

### Google Cloud Storage

A Google Cloud Storage (GCS) bucket reads as an S3 Source, through GCS's S3-compatible XML API and an HMAC key.

1. Make a service account for Polyscope, or pick one, and give it the **Storage Object Viewer** role (`roles/storage.objectViewer`) on the bucket:

   ```sh
   gcloud storage buckets add-iam-policy-binding gs://my-bucket \
     --member=serviceAccount:polyscope@my-project.iam.gserviceaccount.com --role=roles/storage.objectViewer
   ```

2. Create an HMAC key for it, in the Google Cloud console under **Cloud Storage → Settings → Interoperability**, or with:

   ```sh
   gcloud storage hmac create polyscope@my-project.iam.gserviceaccount.com
   ```

   Keep the secret it shows: you can't see it again.

3. Add an **S3-compatible Storage** Source with:
   - **Host**: `https://storage.googleapis.com`
   - **Bucket**: the bucket's name, without `gs://`
   - **Region**: `auto`
   - **Sign in with**: **Access keys**, with the HMAC key's access ID (it starts with `GOOG`) as the access key and its secret as the secret key.

One thing differs from S3: an object stored with `Content-Encoding: gzip`, unless it also has `Cache-Control: no-transform`. GCS decompresses such an object as it sends it, and ignores the range asked for, but lists it at its compressed size. So it opens cut short, or, if its name ends in `.gz`, fails to decompress. Store compressed logs as plain `.gz` files without `Content-Encoding`, as `gcloud storage cp` does unless told otherwise: Polyscope decompresses them itself.

### Other S3-compatible stores

These also work through an S3 Source, with their access keys:

- **Cloudflare R2**: **Host** `https://<account-id>.r2.cloudflarestorage.com`, **Region** `auto`.
- **Backblaze B2**: **Host** `https://s3.<region>.backblazeb2.com`, with the bucket's region, like `us-west-004`, as **Region**.
- **Wasabi**: **Host** `https://s3.<region>.wasabisys.com`, with the bucket's region as **Region**.
- **DigitalOcean Spaces**: **Host** `https://<region>.digitaloceanspaces.com`, with the Space's region, like `nyc3`, as **Region**.

## Azure Blob Storage

A container in an Azure storage account, Data Lake Gen2 ones (with a hierarchical namespace) included. Blobs are shown as folders and files split on `/`, as S3 keys are.

- **Sign in with**:
  - **Connection string**: the storage account's, from its **Access keys** page in the Azure portal. It's stored encrypted by your operating system's secure storage, like an S3 secret key.
  - **SAS**: a SAS URL or token, stored the same way. Pasting a SAS URL fills in the account and container. It needs the **List** and **Read** permissions, and the Source says so when it has expired.
  - **Azure CLI**: signs in as you, with Azure's default credentials: your `az login`, `AZURE_*` environment variables, or a managed identity on an Azure VM. Polyscope stores nothing. Your identity needs the **Storage Blob Data Reader** role on the account or container; the Source names the role when it's missing, and tells you to run `az login` again when your sign-in has expired.
- **Storage account** and **Container**, and an optional **Prefix** to browse only the blobs under it, like `logs/app`.
- **Blob endpoint**, signing in with a SAS token or Azure CLI: for Azure Government (`https://<account>.blob.core.usgovcloudapi.net`), Azure in China (`https://<account>.blob.core.chinacloudapi.cn`) or the Azurite emulator (`https://127.0.0.1:10000/devstoreaccount1`). Leave it blank for Azure's own. A connection string or SAS URL says where its endpoint is itself.
- **CA bundle**: a PEM file of extra CA certificates to trust, for TLS inspection by a private CA.
- **Proxy**: like `http://proxy.corp:3128`. Otherwise the [proxy environment variables](#proxy-environment-variables) apply.

The proxy and CA bundle are for reaching the storage account and, signing in through Azure CLI, for getting a token from Microsoft Entra ID. A managed identity's endpoint is always reached directly, the Source's own Proxy or not. The `az` command itself follows Azure CLI's own proxy settings, not these.

Gzip and zstd blobs open decompressed, and a blob over the Large File threshold opens end-first, read in ranges. Blobs don't grow, so they can't be followed.

![An Azure Blob Storage container of archived logs, by service and day, with a gzipped log open decompressed](images/azure-blob.png)

In VS Code, a connection string or SAS is kept in VS Code's SecretStorage, and under Remote-SSH, WSL or Dev Containers, **Azure CLI** signs in with the remote machine's `az login` and environment, as an S3 Source uses its AWS profiles.

## Kubernetes Files

The files in one folder inside the pods of one Workload, read over `exec` the way `kubectl exec … cat` would.

- **Context**: from your kubeconfig. Polyscope reads the one `kubectl` uses (`KUBECONFIG`, or `~/.kube/config`), and auth plugins like `aws` or `kubelogin` work as they do for `kubectl`. The cluster is reached through the context's `proxy-url`, or else the [proxy environment variables](#proxy-environment-variables).
- **Namespace**: where the Workload is. It suggests the cluster's namespaces as you type.
- **Workload**: a Deployment, StatefulSet or DaemonSet in that namespace.
- **Path**: the absolute path of a folder in the containers, like `/var/log`. It suggests where the Workload's volumes are mounted.

When the Workload has several pods, each shows as a folder of its own, since each pod's volumes can differ. With only one pod, the Source lists that pod's files directly, and hovering over the Source shows which pod it is and how it's doing. If that pod is replaced, say by a rollout, refreshing the Source lists its replacement. Pods with several containers get a folder per container. Files are listed and read with `sh` and basic tools like `stat`, so containers without them (distroless images, for example) can't be browsed.

## Kubernetes Logs

Every container log in one namespace, laid out the way the cluster runs them, and the namespace's **Events**.

- **Context** and **Namespace**, as for Kubernetes Files.

The tree starts with **Events**: every Event in the namespace, like a pod scheduled, an image failing to pull or a probe failing, listed even when the namespace has no Workloads. See [Kubernetes Events](reading.md#kubernetes-events). Below it, the tree groups the namespace's Workloads: **Deployments**, **StatefulSets**, **DaemonSets**, **CronJobs** (with their Jobs), **Jobs**, and any **Pods** no Workload owns. Along the way it shows:

- each Workload's **Ready Count**, like `1/2`;
- each pod's health as a coloured dot, with its status (`Running`, `CrashLoopBackOff`, `OOMKilled`…) and restarts in its tooltip;
- **init** and **sidecar** badges on the containers that start first;
- a restart count on a container that has restarted, with why it last ended (`Error`, `OOMKilled`…) in its pod's tooltip.

A level with only one thing in it folds into the row above:

- A pod with only one container doesn't expand: clicking the pod opens that container's log, and its tooltip names the container.
- A Workload or Job with only one pod stands in for that pod: it shows the pod's health dot (and restarts, if the pod has one container) after its Ready Count, and its tooltip names the pod. With one container too, clicking the Workload opens that container's log; with several, it expands straight to the containers.
- A CronJob that has run only one Job stands in for that Job, and so for its pod too, if it has just the one.

The groups (**Deployments**, **CronJobs**…) always expand, however few Workloads they hold. When things change, say a rollout or scaling replaces or adds pods, or a sidecar is added, choose **Refresh** on the row to bring the tree up to date: a Workload that now has several pods expands to list them, and one that's back to one pod folds it in again. Logs already open stay with the pod and container they were opened from. A Workload scaled down to no pods, or a CronJob that hasn't run yet, doesn't expand at all; choose **Refresh** on it once it has.

Right-click a Workload, pod or container for **Copy name**, to paste it into `kubectl`, say. A row standing in for a Job, pod or container also offers to copy that one's name, like **Copy pod name**. Right-click a Workload or pod for **Show Events**, to see its Events (a Workload's with those of its ReplicaSets or Jobs and pods) in a tab of their own: see [Kubernetes Events](reading.md#kubernetes-events).

Click a container to read its log, or turn on **Follow** to watch it live. Once a container has restarted, turn on **Previous** in its log's toolbar to read its **Previous Log**, the log of its run before the last restart, and off again to go back. See [Reading files and logs](reading.md#logs).

![A crashing container's Previous Log, switched to with Previous in the log's toolbar](images/previous-log.png)

## Docker Logs

Every container log on one Docker engine, running or stopped, grouped the way Docker Compose runs them. It reads the engine's API directly, so it doesn't need the `docker` command, and never starts, stops or changes a container.

- **Context**: which engine to read, from the contexts the Docker CLI knows (`docker context ls`). **default** reaches the engine `docker` reaches when you don't name a context. That's the engine `DOCKER_HOST` names if it's set, or else the context `DOCKER_CONTEXT` names, or else the CLI's current context (`docker context use`), or else the local engine: its socket, or its named pipe on Windows. Pick a context by name to always use that one. The field's hint shows where the context's engine is.

A new Source is named after its context (**Docker** for **default**). **Test connection** reaches the engine and tells its version, like `Docker Engine 27.3.1` or `Podman Engine 5.2.0`.

### Contexts and engines

Polyscope reads the contexts in the Docker CLI's config folder: `DOCKER_CONFIG`, or else `~/.docker`. Make one with `docker context create`. It can reach an engine:

- **on this machine**, over a `unix://` socket or, on Windows, an `npipe://` named pipe;
- **over SSH**, as `ssh://user@host` (see below);
- **over TCP**, as `tcp://host:2376`. If the context has TLS material (made with `docker context create … --docker "host=tcp://…,ca=…,cert=…,key=…"`), Polyscope uses its CA, certificate and key, as `docker` does. With no CA, it trusts your operating system's CAs. With `skip-tls-verify`, it doesn't check the engine's certificate. Without TLS, it speaks plain HTTP, which anyone on the network can read, so keep that to engines on your own machine. A `DOCKER_HOST=tcp://…` with `DOCKER_TLS_VERIFY=1` uses the `ca.pem`, `cert.pem` and `key.pem` in `DOCKER_CERT_PATH`, or else in the config folder, as `docker` does.

An **`ssh://` context** (made with `docker context create … --docker "host=ssh://user@host"`) reaches the engine on that host through the same SSH client as [SSH Files](#ssh-files), not your `ssh` command. Picking one shows **Sign in with**, as for an SSH Files Source: **SSH agent** (the default), **Key file** with its **Passphrase**, or **Password**. The context's host can be a `Host` alias from your `~/.ssh/config`, whose `HostName`, `Port`, `User`, `IdentityFile` and `ProxyJump` are used as for SSH Files (see [What Polyscope reads from your SSH config](#what-polyscope-reads-from-your-ssh-config)), and its host key is checked the same way: one that isn't known yet is offered for you to trust ([Host keys](#host-keys)). On the host, Polyscope runs `docker system dial-stdio`, as the Docker CLI does, so the host needs the `docker` command on the PATH a command run over SSH gets, and the user you sign in as needs to be allowed to use the engine there, usually by being in the `docker` group. If either is missing, the Source says which.

The Source keeps one SSH connection to the host while it's connected, shared by all its tabs and Follows. If it drops, the next thing you expand or open reconnects it, and Follows going on stop, saying the connection was lost. An OpenSSH server lets one connection run 10 commands at once by default (`MaxSessions`), and each Follow takes one, so Follows beyond what one connection allows go over more connections to the host, each signed in to as the first was (through the same bastions, if there's a `ProxyJump`) and closed once nothing runs on it. If your SSH agent asks you to confirm each use of a key (a security key you touch, `ssh-add -c`, or a password manager's agent), it asks again for each of those connections. Polyscope opens no more than 16 connections to one host.

**Docker Desktop** on Windows and macOS works with **default**: Docker Desktop makes its own context (`desktop-linux`) the current one, or serves the usual socket or pipe. **Colima**, **Rancher Desktop** and **OrbStack** set up a context of their own too, so picking it, or leaving **default** while it's current, works the same way.

**Podman** works through its Docker-compatible socket. Start it with `systemctl --user enable --now podman.socket` on Linux (on macOS and Windows, `podman machine start` serves it). Then either make a context for it:

```sh
docker context create podman --docker "host=unix://$XDG_RUNTIME_DIR/podman/podman.sock"
```

or set `DOCKER_HOST` to that socket in the environment Polyscope starts in, and leave the Context on **default**. An app opened from the Dock, Finder or a desktop launcher doesn't get the variables your shell sets, so a context is the surer way. On macOS, `podman machine inspect` shows the socket's path. Containers made by `podman compose` are grouped by their Compose labels, as Docker's are.

On Linux, using the engine's socket takes permission. If the Source says it isn't allowed to use the socket, add yourself to the `docker` group (`sudo usermod -aG docker $USER`), then sign out and back in.

### The tree

The tree groups containers by **Compose project**, then by **service**. Containers that Compose didn't start go under **Standalone**, after the projects. Stopped and exited containers are listed too, so you can read the log of the one that crashed.

As in Kubernetes Logs, a level with only one thing in it folds into the row above. A service with one container opens that container's log when clicked, and a project with one service stands in for it. **Standalone** always expands. Choose **Refresh** on a row to pick up new or removed containers.

Each container shows its **Container Status** as a coloured dot, with the status in its tooltip:

- **Running**, or **Exited (code)** once it has stopped (**OOMKilled** if it ran out of memory);
- **Restarting** while the engine restarts it, **Paused**, or **Dead**;
- **Unhealthy** while its healthcheck fails, or **Starting** until the healthcheck first passes;
- **Created** or **Removing** on the way in or out.

A container that has restarted shows how many times, as in Kubernetes Logs. Its tooltip also gives its image and when it started, or when it exited. Right-click a row for **Copy name**, to paste into `docker logs`, say.

![A Docker Logs Source's Compose project, each service with its Container Status, and one service's log followed live](images/docker-logs.png)

### Reading and following

Click a container to read its log, with the same toolbar as any log: **Last N lines**, **Timestamps**, **Wrap** and **Follow**. stdout and stderr show together, in the order they were written. A container with a TTY has its log shown as it was written. See [Reading files and logs](reading.md#logs).

Docker keeps every run of a container in one log, so there's no **Previous** toggle. A Follow carries on when the container restarts instead: it marks the restart in the log and goes on with the next run. When the container exits for good, the Follow says so and stops. If the container is removed, its tab keeps what it showed, with a note that it's gone.

### Log drivers

Polyscope reads a log the way `docker logs` does, so only from engines that keep a copy of it. The `json-file`, `local` and `journald` drivers always do. Others (`syslog`, `gelf`, `fluentd`, `awslogs`, `splunk`…) send the log elsewhere, and are readable only while Docker's dual logging keeps a local copy, which is on unless it was turned off. When there's no copy, or the driver is `none`, the log says so and names the driver, so you know where the log went.

## CloudWatch Logs

The log groups of one AWS region in CloudWatch Logs, where Lambda functions, ECS and Fargate tasks, API Gateway, EKS's control plane and much else send their logs.

- **Sign in with**, as for an [S3 Source](#s3-compatible-storage):
  - **AWS profile** (the default): a profile from your AWS config and credentials files, SSO ones included, or the default credential chain. When an SSO profile's session has ended, the Source tells you to run `aws sso login --profile <name>`.
  - **Access keys**: an access key and secret key, the secret key stored encrypted by your operating system's secure storage.
- **Region**: the one region the Source shows. It's filled in from the profile's region until you choose another. For several regions or accounts, add a Source for each.
- **Log group prefix**: optional. Shows only the log groups whose names start with it, like `/aws/lambda/orders-`.
- **Endpoint**: optional. For a VPC endpoint (`https://vpce-….logs.eu-west-1.vpce.amazonaws.com`) or GovCloud (`https://logs.us-gov-west-1.amazonaws.com`). Left blank, it's the region's own, or the one `AWS_ENDPOINT_URL_CLOUDWATCH_LOGS` names.
- **CA bundle**: a PEM file of extra CA certificates to trust, for TLS inspection by a private CA.
- **Proxy**: like `http://proxy.corp:3128`. Otherwise the [proxy environment variables](#proxy-environment-variables) apply.

A new Source is named after its region and prefix, like `eu-west-1 /aws/lambda/orders-`. **Test connection** signs in and lists log groups.

### The tree

The Source lists its log groups by name, 50 at a time, with **Load more…** for the next ones. A log group's tooltip gives its stored size and how long it keeps events. Under each log group are its streams, newest event first, 50 at a time, each with the time of its last event.

### Reading and following

Clicking a log group expands it. Right-click it and choose **Open log** to open it as **one log**: the events of all its streams, interleaved by time. Each line starts with a short form of its stream's name, so you can tell instances apart: the end of a Lambda stream's name, like `[0123abcd]`, or an ECS task's id, cut to its first 8 characters. To read one instance or task alone, click its stream under the log group.

![An ECS service's log group opened as one log, each line starting with the task it came from](images/cloudwatch-logs.png)

Logs open with the same toolbar as any log: **Last N lines**, **Timestamps** (each event's CloudWatch timestamp), **Wrap** and **Follow**. An event with several lines, like a stack trace, keeps them, each with the event's timestamp. **Load earlier** adds the lines before the first one shown. There's no **Previous** toggle, and no restarts.

A **Follow** asks CloudWatch for new events every 2 seconds, so it's a few seconds behind. A Source asks for all its Followed logs together, on one schedule, so following several logs doesn't flood your account's API quota, which is shared with other tools. A log group's Follow picks up streams created after it started, like a new Lambda instance or ECS task. If AWS throttles the requests, the Source asks less and less often, down to every 30 seconds, and the tab says **Following slowed: AWS is throttling** until it catches up.

If a log group or stream is deleted while its tab is open, the tab keeps what it showed and says it no longer exists.

### What it costs

Polyscope calls only four CloudWatch Logs APIs: `DescribeLogGroups`, `DescribeLogStreams`, `GetLogEvents` and `FilterLogEvents`. AWS doesn't charge per call for any of them. It never uses **Live Tail**, which is billed per minute, or **Logs Insights**, which is billed per GB scanned, so browsing and following logs adds no CloudWatch charges to your bill (checked against [AWS's CloudWatch pricing](https://aws.amazon.com/cloudwatch/pricing/) in October 2026; see [ADR 0008](adr/0008-cloudwatch-reads-only-through-unbilled-apis.md)). As with anything that leaves AWS, the log data you read counts as data transfer out, billed at EC2's data transfer rates.

### Permissions

The identity the Source signs in as needs these IAM actions, on the log groups it should read:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["logs:DescribeLogGroups", "logs:DescribeLogStreams", "logs:GetLogEvents", "logs:FilterLogEvents"],
      "Resource": "*"
    }
  ]
}
```

The AWS managed policy **CloudWatchLogsReadOnlyAccess** includes them. When one is missing, the Source or the log names it, like `logs:FilterLogEvents`.

In VS Code, a CloudWatch log opens in a Polyscope viewer tab, a secret key is kept in VS Code's SecretStorage, and under Remote-SSH, WSL or Dev Containers the Source uses the remote machine's AWS config, credentials and SSO sessions, as an S3 Source does.

## systemd Journal

The journal of a Linux host's systemd units: nginx, sshd, a database, your own services, and anything else systemd runs, read as `journalctl -u <unit>` reads it. It never starts, stops or changes a unit.

- **Target**:
  - **Host over SSH**: a server's journal, reached over SSH. Its **Host**, **Port**, **User** and **Sign in with** fields are [SSH Files](#ssh-files)' own, and work the same way: `~/.ssh/config` aliases and `ProxyJump`, the SSH agent, key files and passwords, and the same [host key](#host-keys) check, sharing the keys you trusted for SSH Files. Passphrases and passwords are kept, copied and forgotten as an SSH Files Source's are.
  - **This machine**: the one Polyscope runs on. It's offered only on Linux.

A new Source is named after its host, or **This machine**. **Test connection** connects and checks that `journalctl` runs and the system journal can be read. A host without `journalctl`, one not running systemd, says there's no journal on it.

Over SSH, Polyscope runs only `journalctl` and `systemctl`, with arguments it builds itself, over the Source's SSH connection: it needs no SFTP and nothing else on the server. The unit list, every log read and every Follow share that connection, as an SSH Files Source's tabs do, with Follows beyond what one connection allows going over more connections to the host, as for [an `ssh://` Docker context](#docker-logs); if it drops, the next thing you open or refresh reconnects it, and a Follow under way stops, saying so. **Disconnect** closes it.

### Permissions

Reading the whole system journal takes a user in the `systemd-journal` or `adm` group (on Fedora and RHEL, `wheel` works too): you, on this machine, or the user signing in, over SSH. Add one with `sudo usermod -aG systemd-journal <user>`, then sign in afresh (over SSH, **Disconnect** the Source and expand it again). Without it, the Source says so and names the groups. Polyscope never uses `sudo`.

### The tree

The tree is one flat list of the system units that have journal entries of their own, by name, so a unit's type shows as the end of its name (`.service`, `.timer`, `.socket`…). Units that have never logged anything are left out. Each loaded unit shows its active state as a coloured dot (**active**, **failed**, **inactive**, or **activating** and the like on the way), with its description in the tooltip; **failed** units come first. Units systemd no longer has loaded, like a finished transient unit, have no dot. Choose **Refresh** on the Source's row to pick up units that have logged since.

### Reading and following

Click a unit to read its journal, with the same toolbar as any log: **Last N lines**, **Timestamps** (each entry's journal timestamp, in UTC), **Wrap** and **Follow**. Each entry is a line (an entry of several lines gives as many, each with its timestamp), and systemd's own messages about the unit, like `Started …` and `Failed with result 'exit-code'`, are among them. An entry's priority shows as a log level before its message: **CRIT** (emerg, alert and crit), **ERROR**, **WARNING** and **DEBUG**; notice and info, a service's ordinary output, show none.

The journal is one log across a unit's restarts, so a Follow carries on when the unit restarts, and there's no **Previous** toggle and no restart count.

![A server's systemd units with their active states, and a failed unit's journal, its errors and warnings marked](images/systemd-journal.png)

A unit's journal goes back as far as the journal keeps it, across reboots where it's kept on disk; there's no picking one boot. Per-user units (`journalctl --user`) aren't read, and there's no filtering by journal field.

In VS Code, a unit's journal opens in a Polyscope viewer tab. Under Remote-SSH, WSL or Dev Containers, Polyscope runs on the remote machine, so **This machine** is the remote's journal, offered when the remote runs Linux, and a host over SSH is reached from there, with the remote's SSH config, `known_hosts` and agent.

## IBM MQ

The Queues of one queue manager, each with how many Messages are waiting on it. Polyscope reads them through **mqweb**, the web server that comes with IBM MQ and serves its REST API and web console, so there's no MQ client to install. It never puts, gets, moves or deletes a Message, and changes nothing on the queue manager.

### What to ask your MQ administrator for

- **mqweb, running and reachable.** It's an optional part of IBM MQ, started with `strmqweb`, and listens on port 9443 unless it's been changed. If the MQ Console opens in your browser, it's there.
- **A user with the `MQWebAdminRO` role**, mqweb's read-only administrator. It lists Queues and is refused every change. `MQWebAdmin` works too, but may do more than Polyscope ever needs; `MQWebUser` alone can't list Queues. Roles are given in mqweb's configuration, `mqwebuser.xml`.

### Settings

- **mqweb address**: like `https://mq.internal:9443`; `https` is assumed. An address copied from the MQ Console works: the path from `/ibmmq` on is dropped.
- **Queue manager**: its name, like `QM1`, capitals and all.
- **Sign in with**:
  - **Password**: a **User** and **Password** mqweb knows. The password is stored encrypted.
  - **Client certificate**: a **Certificate file**, PEM or PKCS #12 (`.p12`, `.pfx`), which mqweb is set up to map to a user. A PEM certificate's **Private key file** can be left blank if the key is in the same file. A **Passphrase**, for an encrypted key or a PKCS #12 file, is stored encrypted; the files are read from where they are each time the Source connects.
- **CA bundle**: a PEM file of CA certificates to trust as well as the OS's own. mqweb starts out with a self-signed certificate, which needs one until your administrator replaces it.
- **Verify TLS certificates**: turn it off only when you must. The Source shows a **TLS** warning while it's off.
- **Proxy**: like `http://proxy.corp:3128`. Otherwise the [proxy environment variables](#proxy-environment-variables) apply.

A new Source is named after its queue manager. **Test connection** lists the Queues, and says which step failed: mqweb couldn't be reached, something else answered at that address, its certificate isn't trusted, the user or password was refused, the queue manager isn't known or isn't running, or the user signed in but lacks the role.

### The tree

**Queues** lists the queue manager's local and alias queues by name, a hundred at a time, with **Load more…** for the rest. The number at the end of a row is how many Messages are waiting; an alias shows its target's, or nothing when the target is a topic, or isn't a local queue on this queue manager. Remote and model queues hold no Messages, so they aren't listed.

The queue manager's Dead-letter Queue is marked **Dead-letter**. MQ's own `SYSTEM.` queues are hidden, unless one of them is the Dead-letter Queue, as `SYSTEM.DEAD.LETTER.QUEUE` often is.

Depths are as they were when the Queues were listed. Choose **Refresh** on the Source's row, or right-click **Queues**, to read them again.

### The Messages on a Queue

Click a Queue to **Peek** it: read the Messages waiting on it without taking any. Double-click it to open it in a tab of its own. In VS Code, its Messages open in a Polyscope viewer tab, and each Message in another, or in VS Code's editor (see [Polyscope for VS Code](installing.md#polyscope-for-vs-code)). Under Remote-SSH, WSL or Dev Containers, the remote machine reaches mqweb.

Peeking needs more than listing Queues does:

- **IBM MQ 9.1.3 or later.**
- **The `MQWebUser` role** for the user, as well as `MQWebAdminRO`.
- **MQ's own authority to browse and inquire** on the Queue (`BROWSE` and `INQ`), given with `SET AUTHREC` or `setmqaut`.

Messages are listed in delivery order, the order MQ would hand them out: on a Queue that delivers by priority, an urgent Message comes before older ones. Each row shows the Message's ID, format and correlation ID (the ends of long IDs; point at one to see it whole), and then its size and the start of its payload, which are read for the rows in view as you scroll. mqweb doesn't tell when a Message was put, so there's no time.

- **First N Messages**: how many to show: 100 (the default, set in **Settings**), 500, 1K, or a number you type. It's remembered for the Source.
- **How many are shown**, of those waiting when the Queue was Peeked. Some of the rest may not be ones that can be Peeked, like those not committed yet.
- **Load more**: add the Messages after those shown, as many again.
- **Refresh**: Peek the Queue again. The list is a snapshot, taken at the time in the toolbar; it never changes by itself, so a Message something has since taken stays listed, and says it's no longer on the Queue if its payload hadn't been read.

### Reading a Message

Click a Message in the list to preview it, or double-click it to keep it open in a tab of its own. Its properties are at the top, and fold away; its payload is below, in the editor, highlighted as JSON or XML if that's what it is. Searching it, wrapping its lines and choosing another encoding or language work as they do for files. The status bar shows its Queue, its ID and its payload's size.

- A Message is open in only one tab at a time: opening it again brings up its tab, in whichever Pane holds it.
- The tab keeps showing the Message as it was when Peeked, whatever happens to it on the Queue. **Refresh** Peeks it again, and says it's no longer on the Queue if something has taken it since.
- Its properties are those mqweb tells: its ID, correlation ID, reply-to, expiry, format and whether it's persistent, and from IBM MQ 9.3 its priority and user properties too. mqweb never tells when a Message was put, by whom, or its backout count, so they aren't shown.

- **Pretty-print** lays out a JSON or XML payload with a line for each part. It's off to begin with, so you first see the payload exactly as it came. Only the whitespace between its parts changes: numbers keep every digit, and XML elements that hold text are left alone. A payload that isn't well-formed stays as it is, and the tab says so.
- **Save a copy…** saves the payload to a place on your computer, exactly as its bytes are, pretty-printed or not. **Save with properties…** also saves the Message's properties beside it, as JSON, in a file named after the copy with `.properties.json` added. One already there is replaced only when the copy it was saved with is; otherwise Polyscope asks for another name.
- A binary payload shows as hex, its first 1 MB if it's larger. Choose an encoding in the status bar to see it as text. mqweb gives only text, so this doesn't come up with IBM MQ.

Some things can't be shown:

- **Payloads that aren't text.** mqweb reads only Messages in the `MQSTR` format and JMS text Messages. Any other opens with only its ID, format and correlation ID, and says its payload can't be read. That goes for every Message the queue manager itself put on the Dead-letter Queue: their format is `MQDEAD`.
- **All but the first Message with an ID.** An application can give several the same one, and mqweb reads only the first. The list says the others' payloads can't be read, and the first one's tab says there are others.
- **Queues with `GET(DISABLED)`**, which can't be Peeked. Polyscope says so, rather than show them as empty.
- **Aliases of anything but a local queue** on the same queue manager.

## Solace PubSub+

The Queues of one Message VPN, the Messages on them, and those published to its topics. Polyscope lists Queues, each with how many Messages are waiting on it, through **SEMP**, the broker's management API, and opens them, and Follows topics, with Solace's own messaging client, **`solclientjs`**, which you install. It only ever **Peeks** at Queues, and is sent copies of what's published to topics: it never publishes, takes, acknowledges, moves or deletes a Message, and leaves nothing on the broker once it disconnects.

A Source can have either of the two, or both:

| | Lists Queues | Shows depths | Opens Messages | Follows topics |
| --- | --- | --- | --- | --- |
| A SEMP login alone | Yes | Yes | No | No |
| `solclientjs` and a client username alone | Those you name | No | Yes | Yes |
| Both | Yes | Yes | Yes | Yes |

With neither, there's nothing a Source could do, and Polyscope won't add it.

### Getting `solclientjs`

Solace's licence doesn't let Polyscope include its client, so you install a copy, with [Node.js](https://nodejs.org)'s `npm`:

1. In a folder of its own, say `solace` in your home folder, run `npm i solclientjs@10`. Installing it is subject to Solace's licence.
2. In Polyscope's **Settings**, under **Messages**, set **Solace client (solclientjs)** to that folder. The package's own folder, `node_modules/solclientjs`, works too.

Polyscope checks that what's there says it's `solclientjs`, and version 10, before running any of it, and then that it behaves as it. That catches a wrong folder, not a package made to deceive: Polyscope runs the code there, so point it only at a copy you trust. After updating the copy, restart Polyscope.

Under Remote-SSH, WSL and Dev Containers, the VS Code extension runs on the remote machine, so install it there.

### What to ask your Solace administrator for

- **To list Queues, the broker's SEMP address.** It's the address PubSub+ Manager opens at. A software broker serves it on port 1943 (`https`) or 8080 (`http`) unless that's been changed; for PubSub+ Cloud, it's with the service's management connection details.
- **And a management user with read-only access to the Message VPN.** That's a login for PubSub+ Manager and SEMP, with the VPN access level `read-only`; it needs no global access. A **client username**, which applications connect with, isn't one: SEMP refuses it as a wrong password.
- **To open Messages and Follow topics, the broker's messaging address.** It's where applications connect: on port 55443 over TLS (`tcps`) or 55555 without (`tcp`), unless that's been changed.
- **And a client username with `read-only` permission on the Queues.** That lets it Peek them, and not take a Message, which is all Polyscope needs. Its client profile has to let it receive guaranteed messages, as it does unless that's been changed.
- **To Follow topics, that the client username may subscribe to them.** Its ACL profile's subscribe rules say which. It needs nothing else for it: no Queue, no endpoint, and no guaranteed messages.

### Settings

- **Message VPN**: its name, like `default`, capitals and all.
- **Queues**:
  - **List through SEMP**: every Queue, with how many Messages are waiting on it.
  - **Name them**: for when you have no SEMP login. Put the **Queue names** one to a line, capitals and all. They show no depth, as there's no telling it, and a name that's wrong is only found out when you open it.
- **SEMP URL**, when Queues are listed through it: like `https://solace.internal:1943`; `https` is assumed. An address copied from PubSub+ Manager works, and the path from `/SEMP` on is dropped.
- **Sign in with**:
  - **Password**: the management **User** and **Password**. The password is stored encrypted.
  - **Client certificate**: a **Certificate file**, PEM or PKCS #12 (`.p12`, `.pfx`), which the broker is set up to map to a user. A PEM certificate's **Private key file** can be left blank if the key is in the same file. A **Passphrase**, for an encrypted key or a PKCS #12 file, is stored encrypted; the files are read from where they are each time the Source connects.
- **Messaging**, how it opens Queues and Follows topics. With a SEMP login, leave its address blank to only list them.
  - **Messaging address**: like `tcps://solace.internal:55443`; `tcps`, and the usual port, are assumed. `wss` and `ws` addresses work too.
  - **Sign in with**: a **Client username** and **Client password**, or a client certificate, as for SEMP.
  - **Topic Subscriptions**: the topics to show in the sidebar, one to a line, or none. Changing them keeps the Source connected and its Follows going. See [Topics](#topics).
- **CA bundle**: a PEM file of CA certificates to trust as well as the OS's own, for both addresses.
- **Verify TLS certificates**: turn it off only when you must. The Source shows a **TLS** warning while it's off.
- **Proxy**, for SEMP alone: like `http://proxy.corp:3128`. Otherwise the [proxy environment variables](#proxy-environment-variables) apply. `solclientjs` can't use a proxy, so the messaging address is always reached directly.

A new Source is named after its Message VPN. **Test connection** checks both ways in, those that are filled in, and says which step failed: the broker couldn't be reached, something else answered at that address, its certificate isn't trusted, the user or password was refused, the user signed in but may not read the Message VPN, or there's no such Message VPN. Until Settings has `solclientjs`, only SEMP is checked. A Source with a SEMP login still connects, and lists its Queues, when it can't sign in to open them; opening one says why.

### The tree

**Queues** lists the Message VPN's queues by name, a hundred at a time, with **Load more…** for the rest, or those you named. The number at the end of a row is how many Messages are waiting.

Dead-letter Queues, which Solace calls dead message queues, are marked **Dead-letter**: any queue that another names as its dead message queue, and `#DEAD_MSG_QUEUE`, the one queues use unless they name another. Among Queues you named, only that last is known for one. Temporary queues, and the broker's own whose names start with `#`, are hidden, but for `#DEAD_MSG_QUEUE`.

Depths are as they were when the Queues were listed. Choose **Refresh** on the Source's row, or right-click **Queues**, to read them again.

**Topics** lists the Topic Subscriptions you saved on the Source. It's there once the Source can Follow them, or has some.

### Topics

Click a Topic Subscription under **Topics** to **Follow** it: the Messages published to it from then on appear as they come, newest last. To Follow one without saving it, choose **+** (**Follow a topic…**) on the **Topics** row and type it in.

A Topic Subscription is a topic, like `orders/new`, or a pattern with Solace's wildcards: `*` stands for the rest of one level, as in `payments/*/failed`, and `>`, at the end, for one or more levels, as in `orders/>`.

- **A topic keeps no history.** Only Messages published while you Follow it are shown: none from before, nor from while it's stopped.
- **The list keeps the latest 1,000 Messages**, dropping the oldest. Change that with **Followed Messages kept** in Settings. It keeps fewer if their payloads come to more than 256 MB.
- **Pause** holds new Messages back while you read, up to as many as the list keeps, and **Resume** shows them. Turn **Follow** off to stop; a mark shows where it stopped, and the Messages caught stay. Turned on again, it adds to the same list.
- **Opening a Message** shows its properties and payload in a new tab, every time. The broker can't find it again, so it has no **Refresh**, and one the list has dropped can't be opened. Closing the list's tab lets go of its Messages, but for those open in tabs.
- **Disconnecting the Source**, or its connection dropping, stops its Follows and leaves their tabs open. After a drop, turn **Follow** on again to reconnect.

Following takes nothing from your applications, and leaves nothing on the broker once it stops:

- Each Follow is a direct subscription over a connection of its own, which the broker forgets as that closes. No queue or endpoint is made.
- Every subscriber gets its own copy of a Message. When a publisher marks one to be delivered to a single subscriber, Polyscope subscribes at the lowest priority, so an application gets it while there's one to.
- A **shared subscription** (`#share/…`) splits Messages among the applications sharing it, so Following it would take some from them. Polyscope refuses it: Follow the topic itself instead.
- Messages come as direct ones, even those published as persistent, so neither that nor a Message ID is shown, unless its application gave it one. A broker drops direct Messages for a client that can't keep up, so a very busy topic's list may have gaps.

### Messages

Opening a Queue lists its Messages in the order the broker would deliver them, and opening one shows its properties above its payload, as [IBM MQ's](#ibm-mq) do. Binary payloads show as hex.

What Solace makes different:

- **A Message's ID** is the one the broker gave it (its replication group message ID), which no other has. The one an application gave it, if any, shows as **Application message ID**.
- **The time** is when its publisher says it was sent. Solace's client isn't told when the broker got it, so Messages from publishers that don't say show none.
- **Redelivered** is a number only on a queue set to count deliveries. On others, a Message that has come back shows none.
- **A Queue is always read from its start**, as Solace has no way to Peek from a place in it. Loading more, or opening a Message, far down a long Queue takes as long as reading it to there.
- **How many Messages are waiting** is told only when Queues are listed through SEMP, so a Queue you named says just how many are shown. It also takes a moment longer to open: Solace's client doesn't say when it has sent the last Message.
- **User properties holding very large integers**, over 2^53, are shown rounded, marked **≈**, as Solace's client doesn't give them whole.
- **Partitioned queues** can't be Peeked.
- **Map and stream Messages** show the bytes they're sent as, in hex.

## Environments

An **Environment** labels a Source with what kind of system it points at. Its colour shows next to the Source in the sidebar, on its tabs, and at the left of the status bar, so a production log never passes for a staging one.

Polyscope starts with **prod**, **staging**, **qa** and **dev**. Choose one in a Source's **Environment** field, or open **Manage…** there (or **Settings → Manage Environments…**) to add, rename, recolour or delete them. You can also mark an Environment **Protected**, like prod, as one that needs extra care.
