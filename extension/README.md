# Polyscope for VS Code

**Read files, logs and messages wherever they live, without leaving VS Code.** Browse a local folder, a folder on a server, an S3 bucket, an Azure blob container, the files inside a Kubernetes pod, every container log in a namespace or on a Docker engine, the CloudWatch logs of an AWS region, a Linux host's systemd journal, or the Queues of an IBM MQ queue manager or a Solace Message VPN, all from one sidebar and all read the same way.

Chasing a problem across systems usually means a terminal per place: `tail -f` for a server's files, `aws s3 cp` for archived logs, `kubectl logs` and `kubectl exec … cat` for a cluster, `docker logs` per container, the CloudWatch console one log stream at a time, `journalctl -u` for a server's services. Polyscope puts them in one tree, opens them in the editor you already know, and never writes to any of them.

![The Polyscope sidebar in VS Code, following a container's log in a Kubernetes namespace](https://raw.githubusercontent.com/ducttapeworksorg/polyscope/main/docs/images/vscode-kubernetes-logs.png)

## Features

- **Every place in one sidebar.** Local folders, folders on servers over SSH, S3-compatible buckets, Azure blob containers, files inside pods, pod logs, Docker container logs, CloudWatch logs, systemd journals, and IBM MQ and Solace Queues, each configured once as a **Source**.
- **Logs that keep up.** Follow a container's log, or a growing file, live. Pause to read, and pick up where you left off. A crashed container's **Previous Log** is a toggle away, in the same tab.
- **Messages, without taking them.** Click an IBM MQ Queue to **Peek** the Messages waiting on it, and open one to see its properties above its payload. Nothing is consumed, moved or put back, on a Dead-letter Queue either.
- **Files of any size.** A multi-gigabyte file opens end-first in a paged viewer, without downloading all of it. Compressed files (`.gz`, `.zst`) open decompressed.
- **Always know where you are.** Label Sources with an **Environment** like *prod* or *staging*. Its colour tints every tab from that Source, so a file from prod stands out.
- **Feels like VS Code.** Files open read-only in VS Code's own editor, with its search, highlighting and keybindings. The sidebar and viewer tabs take the colours of your theme.
- **Read-only and private.** Polyscope never writes to what it reads and collects no telemetry.

![Local logs open in VS Code's editor, their tabs tinted with the staging Environment's colour](https://raw.githubusercontent.com/ducttapeworksorg/polyscope/main/docs/images/vscode-local-files.png)

## What it reads

| Source Type | What it shows | Signs in with |
| --- | --- | --- |
| **Local Filesystem** | A folder on this machine, or a UNC share on Windows | Your own file permissions |
| **SSH Files** | A folder on a server, read over SFTP, through bastions if your `~/.ssh/config` says so | Your SSH agent, a key file, or a password |
| **S3-compatible Storage** | A bucket, or the keys under a prefix, on AWS S3, Google Cloud Storage, MinIO, Ceph and others ([more](https://github.com/ducttapeworksorg/polyscope/blob/main/docs/sources.md#other-s3-compatible-stores)) | Access keys (HMAC keys for GCS), or an AWS profile (SSO included) |
| **Azure Blob Storage** | A container in a storage account, or the blobs under a prefix, Data Lake Gen2 accounts included | A connection string, a SAS, or your Azure CLI sign-in (`az login`) |
| **Kubernetes Files** | A folder inside every pod of one Deployment, StatefulSet or DaemonSet | Your kubeconfig, as `kubectl` does |
| **Kubernetes Logs** | The logs of every container in a namespace, grouped by Workload, with pod health and restarts | Your kubeconfig, as `kubectl` does |
| **Docker Logs** | The logs of every container on a Docker engine, or Podman, grouped by Compose project and service, with container health and restarts | Your Docker contexts, as `docker` does (local socket, TCP with TLS, or SSH) |
| **CloudWatch Logs** | The log groups of an AWS region, each opening as one log of all its streams, or stream by stream, without calling any API billed per use | An AWS profile (SSO included), or access keys |
| **systemd Journal** | The journal of every system unit that has logged on a Linux host, with its active state, read over SSH or on this machine | Over SSH, as SSH Files does; on this machine, your own user |
| **IBM MQ** | The Queues of a queue manager, with how many Messages are waiting on each and the Dead-letter Queue marked, through its mqweb server | A user and password, or a client certificate |
| **Solace PubSub+** | The Queues of a Message VPN, with how many Messages are waiting on each and the Dead-letter Queues marked, and the Messages on them, Peeked and never taken; and the Messages published to its topics, Followed live | A SEMP (management) login to list Queues; to open them and Follow topics, a client username and Solace's `solclientjs`, which you install |

![An SSH Files Source on a server's /var/log, with its nginx logs open in VS Code's editor](https://raw.githubusercontent.com/ducttapeworksorg/polyscope/main/docs/images/vscode-ssh-files.png)

![An Azure Blob Storage container of archived logs, by service and day, with a gzipped log open decompressed](https://raw.githubusercontent.com/ducttapeworksorg/polyscope/main/docs/images/vscode-azure-blob.png)

![A Docker Logs Source's Compose project, each service with its Container Status, and one service's log followed live in a viewer tab](https://raw.githubusercontent.com/ducttapeworksorg/polyscope/main/docs/images/vscode-docker-logs.png)

![An ECS service's CloudWatch log group opened as one log, each line starting with the task it came from](https://raw.githubusercontent.com/ducttapeworksorg/polyscope/main/docs/images/vscode-cloudwatch-logs.png)

![A server's systemd units with their active states, and a failed unit's journal, its errors and warnings marked](https://raw.githubusercontent.com/ducttapeworksorg/polyscope/main/docs/images/vscode-systemd-journal.png)

## Getting started

1. Choose the Polyscope icon in the activity bar to open the Polyscope sidebar.
2. Choose **+** next to **Sources**, pick a Source Type, fill in where it points, and choose **Test connection**, then **Add Source**.
3. Expand the Source to connect to it, and click a file, a container or a Queue to open it. Choose **Follow** to watch it grow.

![The Add Source dialog in the Polyscope sidebar, for an S3 bucket](https://raw.githubusercontent.com/ducttapeworksorg/polyscope/main/docs/images/vscode-add-source.png)

## Viewer tabs

Followed files, container logs (Kubernetes and Docker), CloudWatch logs, systemd journals and Large Files open in a Polyscope viewer tab, which appends live lines and pages through a multi-gigabyte file. So do an IBM MQ or Solace Queue's Messages, or those of a Solace topic you Follow, as a list, and each Message you open from it, with its properties above its payload. Turn off the `polyscope.ownViewer` setting to open everything in VS Code's editor instead: Log Streams as a snapshot of their Last N lines, with no way to switch to a container's Previous Log, Large Files only up to the "open anyway" limit in Polyscope's Settings, and no Follow. A Queue's or topic's list of Messages still opens in a viewer tab, and so does each Message a topic's list caught, but a Queue's Message opens as its payload in VS Code's editor, with its properties in the hover, unless it has no payload that can be read.

![A Large File in a Polyscope viewer tab, listing every line matching a search](https://raw.githubusercontent.com/ducttapeworksorg/polyscope/main/docs/images/vscode-large-file.png)

## Remote development

Under Remote-SSH, WSL and Dev Containers, Polyscope runs on the remote machine. A Local Filesystem Source browses the remote's disk, SSH Files Sources, and systemd Journal Sources on a host, use the remote's `~/.ssh/config`, `known_hosts` and SSH agent, a systemd Journal Source on **This machine** reads the remote's own journal, Kubernetes Sources use the remote's kubeconfig, with its auth plugins, Azure Blob Storage Sources signing in through Azure CLI the remote's `az login`, Docker Logs Sources the remote's Docker engine and contexts, and S3 and CloudWatch Logs Sources signing in with an AWS profile the remote's AWS config, credentials and SSO sessions. IBM MQ and Solace Sources reach their brokers from the remote, so ones only it can reach work, and read client certificates, and the `solclientjs` that Solace Queues are opened with, from its disk.

## UNC shares on Windows

VS Code blocks UNC paths to any server it hasn't been told to allow, even ones File Explorer opens without a password. A Local Filesystem Source on such a share (`\\server\share\logs`) then fails with "VS Code blocks this share's server". Add the server's name, without backslashes, to the `security.allowedUNCHosts` setting, and restart VS Code:

```json
"security.allowedUNCHosts": ["server"]
```

Setting `security.restrictUNCAccess` to `false` lifts the restriction for every server instead. That turns off a VS Code security protection, so prefer the allow list.

## Secrets and settings

AWS secret keys (S3 and CloudWatch Logs), Azure connection strings and SASs, SSH passwords and key passphrases (SSH Files, Docker Logs and systemd Journal), and IBM MQ and Solace passwords and client certificate passphrases, are kept in VS Code's secret storage, encrypted by your operating system's keychain where it has one. Polyscope for VS Code keeps its own Sources and settings, apart from the desktop app's. The gear at the top of the sidebar opens them.

![Polyscope's Settings in the VS Code sidebar](https://raw.githubusercontent.com/ducttapeworksorg/polyscope/main/docs/images/vscode-settings.png)

## Also a desktop app

Polyscope is also a standalone app for Windows, macOS and Linux, with the same Sources tree. Get it from the [Polyscope website](https://ducttapeworks.dev/polyscope/) or the [Polyscope repository](https://github.com/ducttapeworksorg/polyscope).

## Feedback

Found a bug or missing a Source Type? [Open an issue](https://github.com/ducttapeworksorg/polyscope/issues).
