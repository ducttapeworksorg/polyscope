# Privacy

Polyscope collects **no telemetry**. It has no analytics or crash reporting, and does not phone home.

## What it connects to

Only:

- the **Sources** you configure, plus whatever they need to sign in (your AWS SSO or kubeconfig exec plugins, for example), through any proxy you set (a Solace Source's messaging address is always reached directly);
- for an SSH Files Source, the server and any `ProxyJump` bastions your `~/.ssh/config` names, and your SSH agent, if you sign in through it;
- for an Azure Blob Storage Source, the storage account's blob endpoint (`<account>.blob.core.windows.net`, or the one you set); signing in through Azure CLI, Microsoft Entra ID to get a token, through `az`, the `AZURE_*` variables' service principal, or a managed identity's endpoint on an Azure VM;
- for a CloudWatch Logs Source, the region's CloudWatch Logs endpoint (`logs.<region>.amazonaws.com`, or the one you set), and only its `DescribeLogGroups`, `DescribeLogStreams`, `GetLogEvents` and `FilterLogEvents` APIs, none of which AWS charges per call; never Live Tail or Logs Insights. It reads your AWS config and credentials files, and never writes to them;
- for a Docker Logs Source, the Docker engine its context reaches: the local engine's socket or named pipe, a `tcp://` address, over TLS when the context has TLS material, or, for an `ssh://` context, its host over SSH, signed in and its host key checked as for an SSH Files Source, where it runs `docker system dial-stdio`. It reads your Docker CLI config folder (`DOCKER_CONFIG`, or `~/.docker`) to find contexts, and never writes to it;
- for a systemd Journal Source on a host, that host over SSH, signed in and its host key checked as for an SSH Files Source, where it runs only `journalctl` and `systemctl`; on this machine, it runs them here, and connects to nothing;
- for an IBM MQ Source, the queue manager's mqweb server, at the address you set, which is only read from and never written to: `GET` requests for its Queues and, when you open one, for the Messages on it, and for one you open or refresh, which are Peeked and never taken, and the MQSC command `DISPLAY QMGR`, which mqweb takes as a `POST` but changes nothing, to find the Dead-letter Queue. It reads the client certificate and key files you choose, and never writes to them;
- for a Solace Source, the broker's SEMP management API, at the address you set, which is only read from and never written to: `GET` requests that look the Message VPN up and list its Queues, with how many Messages are waiting on each. When you open a Queue, or a Message on it, Follow a topic, test the connection, or connect a Source whose Queues you named, it also connects to the broker's messaging address, if you set one, through the `solclientjs` you installed, as a client that only Peeks at Queues and subscribes, directly, to the topics you Follow: Messages are never taken, and nothing is published, or left on the broker once it disconnects. The Messages a topic sends are kept in memory while their tabs are open, and nowhere else. The broker is told the client's name, `polyscope/` and a random ID. It reads the client certificate and key files you choose, and never writes to them;
- GitHub Releases, to check for updates.

## What it stores

- **Your Sources, Environments and settings**, in Polyscope's user-data folder.
- **Secrets you enter**, such as S3 and CloudWatch Logs secret keys, Azure storage connection strings and SASs, SSH passwords and key passphrases, and IBM MQ and Solace passwords and client certificate passphrases, encrypted by your operating system's secure storage where one is available: the Keychain on macOS, DPAPI on Windows, the Secret Service on Linux. On a Linux desktop with no Secret Service running (no GNOME Keyring or KWallet), they're only obfuscated, not securely encrypted, so prefer an AWS profile or Azure CLI sign-in there. Kubernetes credentials stay in your kubeconfig, Azure CLI's sign-in in Azure CLI, Docker contexts' TLS certificates and keys in the Docker CLI's config folder, SSH keys in their files or your SSH agent, and IBM MQ and Solace client certificates and their keys in their files. Polyscope doesn't copy them. A Docker Logs Source stores its context's name, and for an `ssh://` context how it signs in, like an SSH Files Source.
- **SSH host keys you trust**, in the user-data folder (`trusted-host-keys.json`): only servers' public keys and the host names and ports they're trusted for. Polyscope reads your `~/.ssh/config`, `known_hosts` and key files, but never writes to them.
- **A local cache of Large Files** you've opened, so they can be paged through and searched. The least recently used files are removed once it passes its size cap (2 GB by default, set in **Settings**).
- **A small log of its own errors**, in the user-data folder (`logs/`, about 2 MB at most). Secret keys, tokens, passwords, passphrases, private keys, credential-bearing URLs, and Azure connection strings' account keys and SAS signatures are redacted before anything is written to it. It never leaves your machine unless you copy it yourself.

Messages' payloads are never written to that log. While it signs in to Solace over TLS, the public CA certificates your computer trusts are in a file in its temporary folder, for `solclientjs` to read.

Nothing Polyscope reads is ever changed: every Source is read-only.

## Diagnostics for bug reports

**Settings → Help → Copy diagnostics** puts the Polyscope, OS and Electron versions and the recent app log on your clipboard, to paste into a bug report. The same redaction applies, and your home folder's path is replaced with `~`, in key file paths too. Read it over before you post it.

## Questions

Email [privacy@ducttapeworks.dev](mailto:privacy@ducttapeworks.dev) with any question about privacy in Polyscope.
