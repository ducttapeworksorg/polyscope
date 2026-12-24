# Development

Polyscope is an Electron app written in TypeScript: React and Monaco in the renderer, and a core in the main process that talks to each Source's backend. It also ships as a VS Code extension, the [Extension Copy](#the-extension-copy). Node 24 is what CI uses.

```sh
npm install
git config core.hooksPath .githooks   # enforces Conventional Commits
npm run dev          # run the app with hot reload
npm run typecheck
npm test             # unit and integration tests
npm run build && npm run test:smoke   # end-to-end tests against the built app
npm run dist         # this platform's installers (and Windows' portable downloads), in dist/
npm run test:extension   # the Extension Copy's tests, in real VS Code
```

A build run from source (`npm run dev` or `npm start`) keeps its Sources, settings and secrets in `Ducttapeworks/Polyscope Dev` in the OS's app-data folder (`%APPDATA%` on Windows, `~/Library/Application Support` on macOS, `~/.config` on Linux), apart from an installed copy's `Ducttapeworks/Polyscope`, so the two can run side by side. `--user-data-dir=<folder>` points either at another folder.

## Where things are

[Architecture](architecture.md) describes every layer, how they talk to each other, and where new code goes. In short:

- `src/main/core/`: the core. Sources, Source Types and their backends, following, the Large File cache, settings and secrets.
- `src/renderer/`: the UI. The sidebar, tabs, viewers, dialogs and status bar. Its strings are in `src/renderer/src/i18n/en.ts`.
- `src/shared/`: the API between the two.
- `tests/smoke/`: Playwright tests that drive the built app.
- `GLOSSARY.md`: the domain's language (Source, Source Type, Environment, Follow, Large File…). `docs/adr/` holds the architecture decisions.

## The Extension Copy

Polyscope for VS Code (ADR 0005) runs the same core in VS Code's extension host, and the same UI in its webviews. It has its own manifest and build, apart from the app's:

- `src/extension/`: the extension host's side. Activation, the `polyscope` file system VS Code's editor reads files through, the sidebar view and viewer tabs, tab decorations, and secrets in VS Code's SecretStorage. `bridge/` carries the UI's `window.polyscope` calls and the core's events between the webviews and the core.
- `src/renderer/extension/`: the sidebar's and viewer tabs' pages, built from the app's UI components.
- `extension/`: the manifest (`package.json`), the README shown in VS Code's Extensions view, and the activity bar icon. Builds land in `extension/dist`. The manifest's version doesn't matter: packaging always uses the app's.
- `scripts/build-extension.mts`: the build.
- `tests/extension/`: the integration tests, which drive real VS Code.

```sh
npm run extension:build   # the extension and its webviews, into extension/dist
npm run extension:vsix    # also packages them as extension/polyscope-<version>.vsix
npm run test:extension    # the integration tests, in a VS Code downloaded into .vscode-test the first time
```

`npm run test:extension` runs the suite twice against one VS Code profile, the second time as if the window had been reloaded. Its tests switch `polyscope.ownViewer` as they go, so both modes are covered. It then drives VS Code's window itself with Playwright (`webviews.spec.ts`), for what the sidebar and viewer tabs show, which VS Code's API doesn't tell. Like the core's integration tests, its S3, Azure Blob Storage and Kubernetes tests are skipped unless their backends are configured (see [Integration tests](#integration-tests)).

To run the extension from source, build it, then start VS Code (or another editor built on it) with it loaded in place of any installed copy:

```sh
npm run extension:build
code --extensionDevelopmentPath="$PWD/extension" --user-data-dir="$PWD/.scratch/vscode"
```

`--user-data-dir` is optional. It gives the run a VS Code profile of its own, so it keeps its Sources and secrets apart from your everyday VS Code's. Without it, a copy run from source and an installed one share them. There's no hot reload: after a change, build again and run **Developer: Reload Window** in that window.

To debug:

- **The extension host**: add `--inspect-extensions=9229` to the `code` command, then attach a Node debugger to port 9229, for example with VS Code's **Debug: Attach to Node Process**. The build has no source maps, so breakpoints go in `extension/dist/extension.js`, which isn't minified.
- **The sidebar and viewer tabs**: run **Developer: Open Webview Developer Tools** with the webview focused.
- **The log**: Polyscope's log is in `logs/` in the extension's global storage folder, `User/globalStorage/ducttapeworks.polyscope` in the user data folder. **Copy diagnostics** in Polyscope's Settings includes its recent lines.

## Integration tests

Some tests run against real backends, and are skipped unless they're configured:

- **S3**: set `POLYSCOPE_TEST_S3_ENDPOINT`, `POLYSCOPE_TEST_S3_ACCESS_KEY` and `POLYSCOPE_TEST_S3_SECRET_KEY` to an S3-compatible store (CI uses [RustFS](https://github.com/rustfs/rustfs)), then `npx vitest run src/main/core/s3`. `npm run test:extension` also runs the Extension Copy's S3 tests then.
- **Azure Blob Storage**: set `POLYSCOPE_TEST_AZURE_CONNECTION_STRING` to a storage account's connection string, then `npx vitest run src/main/core/azure-blob`. CI uses [Azurite](https://github.com/Azure/Azurite) with its well-known development account, over https so that it takes tokens too: make a certificate with `mkdir -p /tmp/azurite && openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/azurite/key.pem -out /tmp/azurite/cert.pem -days 1 -subj /CN=127.0.0.1 -addext subjectAltName=IP:127.0.0.1,DNS:localhost` (and `chmod 644 /tmp/azurite/key.pem`), run `docker run -d -p 127.0.0.1:10000:10000 -v /tmp/azurite:/certs mcr.microsoft.com/azure-storage/azurite azurite-blob --blobHost 0.0.0.0 --skipApiVersionCheck --oauth basic --cert /certs/cert.pem --key /certs/key.pem`, then set `DefaultEndpointsProtocol=https;AccountName=devstoreaccount1;AccountKey=Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==;BlobEndpoint=https://127.0.0.1:10000/devstoreaccount1;`, `NODE_EXTRA_CA_CERTS=/tmp/azurite/cert.pem` and `POLYSCOPE_TEST_AZURE_OAUTH=1`. The last runs the Azure CLI sign-in tests, signing in through a stand-in managed identity whose tokens only Azurite accepts. The tests of an expired `az login` and a missing role run without Azurite, against stand-ins. `npm run test:extension` also runs the Extension Copy's Azure Blob Storage tests then. Run alongside the rest of the suite on a busy machine, the first tests against Azurite can outrun vitest's 5 s timeout; run them on their own, as CI does.
- **SSH**: run `tests/ssh/sshd.sh`, which starts an OpenSSH `sshd` as you on 127.0.0.1:2222, with keys of its own in `/tmp/polyscope-sshd`, and prints the `POLYSCOPE_TEST_SSHD_HOST`, `POLYSCOPE_TEST_SSHD_PORT`, `POLYSCOPE_TEST_SSHD_USER`, `POLYSCOPE_TEST_SSHD_KEY` (the private key), `POLYSCOPE_TEST_SSHD_HOST_KEY` (the server's public host key) and `POLYSCOPE_TEST_SSHD_ROOT` (a folder it serves) settings to run `npx vitest run src/main/core/ssh` with; you need `sshd` installed. `tests/ssh/sshd.sh --down` stops it. Without them the SSH tests still run, against an in-process server.
- **Docker**: run `tests/docker/seed.sh` against the engine the default Docker context reaches (CI uses the runner's own), then `POLYSCOPE_TEST_DOCKER=seeded npx vitest run src/main/core/docker`. The seed waits for its crash-looping container to restart and its unhealthy one to fail its healthcheck, so takes about 15 s. `tests/docker/seed.sh --down` removes the seeded containers afterwards. To test reaching it over TLS too, run `tests/docker/tls.sh` after the seed: it fronts the engine with TLS on 127.0.0.1:2376 (ghostunnel, in a container, asking for a client certificate) and adds the Docker context `polyscope-test-tls`; then add `POLYSCOPE_TEST_DOCKER_TLS_CONTEXT=polyscope-test-tls` to the tests' environment. `tests/docker/tls.sh --down` removes the front, the context and its certificates. To test reaching it over SSH, run `tests/docker/ssh.sh` after the seed: it starts an OpenSSH `sshd` as you on 127.0.0.1:2222, with keys of its own in `/tmp/polyscope-docker-ssh` (or `POLYSCOPE_TEST_DOCKER_SSH_DIR`, if set), and adds the Docker context `polyscope-test-ssh`; you need `sshd` installed and access to the engine yourself. Then add `POLYSCOPE_TEST_DOCKER_SSH_CONTEXT=polyscope-test-ssh POLYSCOPE_TEST_DOCKER_SSH_DIR=/tmp/polyscope-docker-ssh` to the tests' environment. `tests/docker/ssh.sh --down` stops `sshd` and removes the context and keys. Without them the Docker tests still run, against an in-process stand-in engine, which tests TLS through a front of its own.
- **systemd Journal** (Linux only): run `tests/journal/seed.sh` as a user in the `systemd-journal` or `adm` group who may `sudo` without a password (CI uses the Ubuntu runner's own journal). It starts transient units with `systemd-run` and prints `POLYSCOPE_TEST_JOURNAL_COUNTER=…`, the counter unit it started: run `POLYSCOPE_TEST_JOURNAL_COUNTER=… npx vitest run src/main/core/journal src/main/core/systemd-journal` with it. The restart test kills a seeded unit with `sudo -n systemctl kill`. `tests/journal/seed.sh --down` stops the units. With the `POLYSCOPE_TEST_SSHD_*` settings from `tests/ssh/sshd.sh` too, the journal is also read as a host over SSH. Without the seed, only the tests against stand-in `journalctl` and `systemctl` commands run, on this machine and on the in-process SSH server.
- **IBM MQ**: run `tests/mq/broker.sh`, which starts IBM's MQ developer image, accepting its licence, on 127.0.0.1:9443, gives mqweb a user with only the `MQWebAdminRO` role and one that may Peek too, seeds the Queues and Messages the tests expect, and prints the `POLYSCOPE_TEST_MQ_URL`, `POLYSCOPE_TEST_MQ_PASSWORD`, `POLYSCOPE_TEST_MQ_CA` and `POLYSCOPE_TEST_MQ_CONTAINER` settings to run `npx vitest run src/main/core/ibm-mq` with. The tests read the Messages' backout counts in the container, with `docker exec` and `dmpmqmsg -i`, to check that Peeking changes none. It takes under a minute once the image (about 370 MB) is there, and `tests/mq/broker.sh --down` removes the container. The image is for x86-64 only; on an Apple silicon Mac it runs under emulation. Without the broker, only the tests against the in-process stand-in mqweb (`mqweb-test-server.ts`) run, which fail if it's ever asked for anything but a read.
- **Solace PubSub+**: run `tests/solace/broker.sh`, which starts Solace's PubSub+ Standard image, accepting its licence, with SEMP on 127.0.0.1:18080 and messaging on 127.0.0.1:15555 (over TLS, 127.0.0.1:15443), makes a management user who may only read its Message VPN, one with access to none, and a client username that may only browse its Queues and subscribe to topics, seeds the Queues and Messages the tests expect, and prints the `POLYSCOPE_TEST_SOLACE_*` settings to run `npx vitest run src/main/core/solace` with. The tests read the Messages' redelivery counts through SEMP, as its admin, to check that listing and Peeking change none, and what the broker holds for its clients, to check that Following leaves nothing on it. They Peek and Follow with the real `solclientjs`, a dev dependency that may never be bundled, which `scripts/check-bundles.mts` checks after each build. It takes under a minute once the image (about 2 GB) is there, and 1.5 GB of memory; `tests/solace/broker.sh --down` removes the container. The image is for x86-64 and ARM alike. Without the broker, only the tests against the in-process stand-in SEMP (`semp-test-server.ts`), which fail if it's ever asked for anything but a read, and a stand-in `solclientjs` (`solclient-test-package.ts`), which fail if it's ever asked to take a Message, run.
- **CloudWatch Logs** needs no AWS account: its tests run against an in-process stand-in endpoint (`cloudwatch-test-endpoint.ts`) that records every operation called, and fail if any but the four ADR 0008 allows is.
- **Kubernetes**: apply `tests/kind/seed.yaml` to a cluster (CI uses [kind](https://kind.sigs.k8s.io/)), set `POLYSCOPE_TEST_KUBE_CONTEXT`, `POLYSCOPE_TEST_KUBE_RESTRICTED_CONTEXT`, `POLYSCOPE_TEST_KUBE_NAMESPACE` and `POLYSCOPE_TEST_KUBE_FILES_NAMESPACE`, then `npx vitest run src/main/core/kubernetes`. `npm run test:extension` also runs the Extension Copy's Kubernetes tests then. `.github/workflows/ci.yml` shows the full setup.

## Screenshots

The screenshots in `docs/images` are rendered by `npm run build && npm run extension:vsix && npm run screenshots`: the desktop app's by `scripts/screenshots/readme.spec.ts`, from the built app, and Polyscope for VS Code's (`vscode-*.png`) by `scripts/screenshots/vscode.spec.ts`, which installs the packaged `.vsix` into a VS Code of its own, downloaded into `.vscode-test` the first time. Both use `scripts/screenshots/samples.ts`'s folder of sample logs, stand-in Kubernetes API server, stand-in Azure storage account (`samples.ts`'s own), and a stand-in Docker engine, CloudWatch Logs endpoint and SSH server with a systemd journal (the core's test stand-ins, seeded with the same shop), so they need no cluster, engine, cloud account or server, and show nothing real. Both run with a home folder of the samples' own, so nothing from your `~/.ssh`, `~/.aws` or `~/.docker` shows either. To render only one set, name its spec: `npm run screenshots -- vscode`. Rerun them after changing the UI.

The extension's README, which the Marketplace and Open VSX show, links its screenshots from `main` on GitHub, so a new screenshot appears there once it's pushed.

## Icons

`build/icon.png` is rendered from `build/icon.svg` by `npm run icon`.

## Branches and pull requests

Work on a short-lived branch off `main`, named for the change's Conventional Commits type: `feat/portable-exe`, `fix/kube-reconnect`, `docs/installing`.

```sh
git switch main && git pull
git switch -c feat/portable-exe
# commit, then
git push -u origin feat/portable-exe
gh pr create --base main --fill-first
```

Pull requests are merged with **Rebase and merge**, so each commit lands on `main` as written. Every commit message counts, and the PR's title doesn't; `--fill-first` just borrows the first commit's. CI runs on the pull request and again on each push to it. GitHub deletes the branch once it's merged; delete yours too:

```sh
git switch main && git pull
git branch -D feat/portable-exe   # -D: rebasing gave the commits new hashes, so git thinks they're unmerged
```

## Releasing

A release is the last commit on the branch with the changes it ships. When the branch is done, run, on it:

```sh
npm run release              # suggests a version from the branch's commits, and asks before each step
npm run release -- 1.2.3     # or name the version
npm run release -- --dry-run # only print the steps' commands, to run by hand
npm run release -- --yes     # don't ask before each step
```

It suggests the release the Conventional Commits since the last one call for (`feat` a minor bump, a breaking change a major one, or a minor one before 1.0, anything else a patch), and the next `beta` or `alpha` of it. Then it:

1. bumps the version and commits it as `chore: release 1.2.3`: `npm version 1.2.3 --no-git-tag-version`, which updates `package.json` and `package-lock.json`, then `git commit -am "chore: release 1.2.3"`
2. pushes the branch and opens its pull request, if it hasn't one: `gh pr create --base main --fill-first`
3. waits for CI to pass on it: `gh pr checks --watch`
4. merges it: `gh pr merge --rebase`
5. switches to `main`, pulls and deletes the branch
6. tags the release commit on `main`, not on the branch, since rebasing changed its hash, and pushes the tag: `git tag v1.2.3 && git push origin v1.2.3`
7. watches the release workflow: `gh run watch`

Stop at any step, or merge the pull request on GitHub yourself, and `npm run release` picks up from there: on a branch that has bumped the version, even with commits after that one, like a fix for CI, it goes on to the pull request, and once that's merged, or on `main` at an untagged version, it tags. It tags the branch's last commit as it landed on `main`, so those later commits are in the release.

The release workflow checks the tag matches `package.json`'s version, then builds the installers on each platform, and the Extension Copy's `polyscope-<version>.vsix` at that same version, and publishes them to GitHub Releases, where installed copies find them. A tag with a pre-release part, like `v1.3.0-beta.1`, is published as a pre-release, which installed copies don't update to.

Once the GitHub release is out, the workflow publishes its `.vsix` to Open VSX, marked as a pre-release for a pre-release tag, and, for a release only, to the VS Code Marketplace, which takes no pre-release part in a version. Neither takes an access token:

- Open VSX trusts the workflow's GitHub OIDC token directly (`ovsx publish --trusted-publishing`).
- For the VS Code Marketplace, the `vs-marketplace` job signs in to Azure as a Microsoft Entra app, with a federated credential for the `vs-marketplace` environment, and publishes as that app (`vsce publish --azure-credential`). The app is a Contributor on the `ducttapeworks` publisher. Its IDs are the repository variables `AZURE_CLIENT_ID` and `AZURE_TENANT_ID`, and the environment only lets `v*.*.*` tags deploy.

### Pre-releases

Name pre-releases `alpha` or `beta` (`v1.3.0-alpha.1`, `v1.3.0-beta.2`), and nothing else. electron-updater ranks just these two below a release, and a copy on a pre-release updates to anything at least as stable as itself:

| Installed | Updates to |
| --- | --- |
| a release | later releases |
| a beta | later betas and releases |
| an alpha | later alphas, betas and releases |

Any other name, like `rc`, `nightly` or `canary`, is a *custom channel* to electron-updater: a copy on it only ever updates to later versions with the same name, never to a release. A `v1.3.0-rc.1` install would keep saying it's up to date after `v1.3.0` is out, until someone installs a release over it by hand. So a release candidate is a beta here: tag it `v1.3.0-beta.3`, not `v1.3.0-rc.1`.

This is only how copies that update themselves behave. On macOS and in Windows Portable Copies the app asks GitHub for the latest release itself (ADR 0003), so whatever a pre-release is called, those copies are offered the next release and never a later pre-release.
