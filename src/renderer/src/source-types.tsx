import { useEffect, useId, useState, type ComponentType, type ReactNode } from 'react'
import {
  cloudWatchNameOf,
  defaultAwsAuth,
  defaultDockerContext,
  dockerStandaloneGroup,
  filesWorkloadKinds,
  isMessageSource,
  messageAt,
  queueNameOf,
  topicOf,
  topicsPath,
  type AwsAuth,
  type AzureBlobAuth,
  type AzureBlobSourceInfo,
  type CloudWatchLogsSourceInfo,
  type DockerLogsSourceInfo,
  type FilesWorkloadKind,
  type BrokerAuth,
  type IbmMqSourceInfo,
  type JournalTarget,
  type KubeContext,
  type KubernetesFilesSourceInfo,
  type NewSource,
  type S3SourceInfo,
  type NewSolaceMessaging,
  type SolaceQueueList,
  type SolaceSourceInfo,
  type SourceInfo,
  type SourcePath,
  type SourceTypeId,
  type SshAuth,
  type SshFilesSourceInfo,
  type SystemdJournalSourceInfo
} from '@shared/core-api'
import type { Settings } from '@shared/settings'
import { awsRegions } from '@shared/aws-regions'
import { parseSas } from '@shared/azure-sas'
import { ComboBox } from './components/ComboBox'
import {
  BlobStorageIcon,
  BucketIcon,
  CloudWatchLogsIcon,
  DockerLogsIcon,
  HardDriveIcon,
  IbmMqIcon,
  KubernetesFilesIcon,
  KubernetesLogsIcon,
  SolaceIcon,
  SystemdJournalIcon,
  TerminalIcon
} from './components/icons'
import { core, describeError } from './core-client'
import { t, type MessageKey } from './i18n'

export interface FieldsProps<S extends NewSource> {
  value: S
  onChange(value: S): void
  /**
   * Changes the settings as they are when it's applied, for a change made once something has been read: by then, the
   * user may have changed them, and `value` be out of date. Ignored if the Source Type has changed meanwhile.
   */
  update(change: (current: S) => S): void
  /** The Source being edited, if any, e.g. to tell whether a secret is already stored for it. */
  editing?: SourceInfo
}

/** What the renderer needs to show and configure one Source Type: `S` its settings, `I` its Sources. */
export interface SourceTypeUi<S extends NewSource, I extends SourceInfo> {
  label: MessageKey
  hint: MessageKey
  Icon: ComponentType
  /** Settings for a Source that hasn't been filled in yet. */
  blank(): S
  /** The editable settings of an existing Source. */
  settingsOf(source: I): S
  /** Where an entry really is, as the user would recognise it: a path on disk, an object key, and so on. */
  fullPath(source: I, path: SourcePath): string
  /** The fields specific to this Source Type; the Source's name is edited by the dialog itself. */
  Fields: ComponentType<FieldsProps<S>>
}

type SourceTypeUis = { [T in SourceTypeId]: SourceTypeUi<Extract<NewSource, { type: T }>, Extract<SourceInfo, { type: T }>> }

const lastSegment = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/**
 * A Source's name as the setting it's named after changes `from` one value `to` another: filled in while it's blank,
 * kept in step while it's still what was filled in, and left alone once typed.
 */
const nameFollowing = (name: string, from: string, to: string) => (!name.trim() || name === from ? to : name)

/** Whether secrets are only obfuscated on disk, there being no keyring; not until that's known. */
function useWeakSecrets() {
  const [weakSecrets, setWeakSecrets] = useState(false)
  useEffect(() => {
    void window.polyscope.secretStorageIsWeak().then(setWeakSecrets)
  }, [])
  return weakSecrets
}

/** A password or passphrase: typed in, sent to the core once, and never shown again, as the core only says whether one is stored. */
function SecretField({ kind, label = `signIn.${kind}`, value, hint, onChange }: { kind: 'password' | 'passphrase'; label?: MessageKey; value: string; hint?: MessageKey; onChange(secret: string): void }) {
  const weakSecrets = useWeakSecrets()
  return (
    <label className="field">
      <span className="field__label">{t(label)}</span>
      <input
        type="password"
        className="field__input field__input--path"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        spellCheck={false}
      />
      {hint && <span className="field__hint">{t(hint)}</span>}
      {weakSecrets && <span className="field__problem">{t(`signIn.${kind}.weak`)}</span>}
    </label>
  )
}

/** A setting typed in as text. */
function TextField({ label, hint, value, onChange }: { label: MessageKey; hint?: MessageKey; value: string; onChange(value: string): void }) {
  return (
    <label className="field">
      <span className="field__label">{t(label)}</span>
      <input className="field__input field__input--path" value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
      {hint && <span className="field__hint">{t(hint)}</span>}
    </label>
  )
}

/** A Source path on disk under `rootPath`, written with the separator the root path uses. */
function pathOnDisk(rootPath: string, path: SourcePath) {
  if (!path) return rootPath
  const sep = rootPath.includes('\\') ? '\\' : '/'
  return `${rootPath.replace(/[\\/]+$/, '')}${sep}${path.split('/').join(sep)}`
}

function LocalFields({ value, onChange }: FieldsProps<Extract<NewSource, { type: 'local' }>>) {
  const browse = async () => {
    const picked = await window.polyscope.pickFolder()
    if (!picked) return
    onChange({ ...value, rootPath: picked, name: value.name.trim() ? value.name : lastSegment(picked) })
  }

  return (
    <>
      <div className="field">
        <label className="field__label" htmlFor="source-root-path">
        {t('localSource.rootPath')}
      </label>
        <div className="field__row">
          <input
            id="source-root-path"
            className="field__input field__input--path"
            value={value.rootPath}
            onChange={(e) => onChange({ ...value, rootPath: e.target.value })}
            spellCheck={false}
          />
          <button type="button" className="button button--quiet" onClick={browse}>
            {t('localSource.browse')}
          </button>
        </div>
      </div>
      <label className="field field--check">
        <input
          type="checkbox"
          checked={value.showHidden ?? true}
          onChange={(e) => onChange({ ...value, showHidden: e.target.checked })}
        />
        <span className="field__label">{t('localSource.showHidden')}</span>
        <span className="field__hint">{t('localSource.showHidden.hint')}</span>
      </label>
    </>
  )
}

type SshSettings = Extract<NewSource, { type: 'sshFiles' }>

/** The name an SSH Files Source is given from its host and path, like `web-1:/var/log`. */
const sshName = ({ host, path }: Pick<SshSettings, 'host' | 'path'>) => [host.trim(), path.trim()].filter(Boolean).join(':')

function SshFields({ value, onChange, update, editing }: FieldsProps<SshSettings>) {
  // A new Source is named after its host and path.
  const set = (changes: Partial<SshSettings>) => {
    const next = { ...value, ...changes }
    onChange({ ...next, name: nameFollowing(value.name, sshName(value), sshName(next)) })
  }

  return (
    <>
      <SshServerFields value={value} onChange={onChange} set={set} />
      <label className="field">
        <span className="field__label">{t('sshSource.path')}</span>
        <input className="field__input field__input--path" value={value.path} onChange={(e) => set({ path: e.target.value })} spellCheck={false} />
        <span className="field__hint">{t('sshSource.path.hint')}</span>
      </label>
      <SshSignInFields value={value} onChange={onChange} update={update} editing={editing} />
    </>
  )
}

/** The server a Source reaches over SSH, as an SSH Files Source does, or a systemd Journal Source on a host. */
type SshServerSettings = Extract<NewSource, { type: 'sshFiles' | 'systemdJournal' }>

/**
 * The server a Source reaches over SSH: its host (or an ~/.ssh/config alias), port and user. `set` changes the host or
 * user, for the Source to name itself after them.
 */
function SshServerFields<S extends SshServerSettings>({ value, onChange, set }: { value: S; onChange(value: S): void; set(changes: Partial<S>): void }) {
  // Only suggestions: any host can be typed in. What ~/.ssh/config says about an alias shows where it's left blank.
  const sshHosts = useListing(() => core.listSshHosts(), [])
  const configured = sshHosts.items?.find((h) => h.alias === value.host?.trim())
  const hostId = useId()

  return (
    <>
      <div className="field-pair">
        <div className="field">
          <label className="field__label" htmlFor={hostId}>
            {t('sshSource.host')}
          </label>
          <ComboBox
            id={hostId}
            className="field__input--path"
            value={value.host ?? ''}
            options={sshHosts.items?.map((h) => h.alias) ?? []}
            onChange={(host) => set({ host } as Partial<S>)}
          />
          <span className="field__hint">{t('sshSource.host.hint')}</span>
        </div>
        <label className="field">
          <span className="field__label">{t('sshSource.port')}</span>
          {/* Blank is the SSH config's port, or 22; anything that isn't a port is the core's to refuse. */}
          <input
            className="field__input field__input--path"
            inputMode="numeric"
            placeholder={String(configured?.port ?? 22)}
            value={value.port === undefined ? '' : String(value.port)}
            onChange={(e) => onChange({ ...value, ...(e.target.value.trim() ? { port: Number(e.target.value) } : { port: undefined }) })}
            spellCheck={false}
          />
        </label>
      </div>
      <label className="field">
        <span className="field__label">{t('sshSource.user')}</span>
        <input
          className="field__input field__input--path"
          value={value.user ?? ''}
          onChange={(e) => set({ user: e.target.value } as Partial<S>)}
          placeholder={configured?.user}
          spellCheck={false}
        />
        <span className="field__hint">{t('sshSource.user.hint')}</span>
      </label>
    </>
  )
}

/**
 * How a Source signs in over SSH, as an SSH Files Source does, a Docker Logs Source to an `ssh://` context's host, or a
 * systemd Journal Source to its host.
 */
type SshSignInSettings = Extract<NewSource, { type: 'sshFiles' | 'dockerLogs' | 'systemdJournal' }>

/** The way a Source signs in over SSH: through the agent, with a key file and its passphrase, or with a password. */
function SshSignInFields<S extends SshSignInSettings>({ value, onChange, editing }: FieldsProps<S>) {
  const auth = value.auth ?? (value.type === 'sshFiles' ? 'keyFile' : 'agent')
  // Only a secret stored for the way it signs in counts.
  const signsInSame = (editing?.type === 'sshFiles' || editing?.type === 'dockerLogs' || editing?.type === 'systemdJournal') && editing.auth === auth
  const stored = signsInSame && (auth === 'password' ? editing.passwordSet : editing.passphraseSet)

  return (
    <>
      <div className="field">
        <span className="field__label" id="ssh-auth-label">
          {t('sshSource.auth')}
        </span>
        <div className="segmented" role="radiogroup" aria-labelledby="ssh-auth-label">
          {(['agent', 'keyFile', 'password'] as const satisfies SshAuth[]).map((option) => (
            <label key={option} className="segmented__option">
              <input type="radio" name="ssh-auth" value={option} checked={auth === option} onChange={() => onChange({ ...value, auth: option })} />
              {t(`sshSource.auth.${option}`)}
            </label>
          ))}
        </div>
        {auth === 'agent' && <span className="field__hint">{t('sshSource.agent.hint')}</span>}
      </div>
      {auth === 'keyFile' && <KeyFileFields value={value} onChange={onChange} stored={stored} />}
      {auth === 'password' && (
        <SecretField
          kind="password"
          value={value.password ?? ''}
          hint={editing && (stored ? 'signIn.password.stored' : 'signIn.password.missing')}
          onChange={(password) => onChange({ ...value, password })}
        />
      )}
    </>
  )
}

/** The key file that signs in, and its passphrase if it's encrypted. */
function KeyFileFields<S extends SshSignInSettings>({
  value,
  onChange,
  stored
}: {
  value: S
  onChange(value: S): void
  stored: boolean
}) {
  const browseKeyFile = async () => {
    // Key files have no extension of their own to filter by.
    const picked = await window.polyscope.pickFile([{ name: t('network.allFiles'), extensions: ['*'] }])
    if (picked) onChange({ ...value, keyFile: picked })
  }

  return (
    <>
      <div className="field">
        <label className="field__label" htmlFor="ssh-key-file">
          {t('sshSource.keyFile')}
        </label>
        <div className="field__row">
          <input
            id="ssh-key-file"
            className="field__input field__input--path"
            value={value.keyFile ?? ''}
            onChange={(e) => onChange({ ...value, keyFile: e.target.value })}
            spellCheck={false}
          />
          <button type="button" className="button button--quiet" onClick={browseKeyFile}>
            {t('sshSource.browse')}
          </button>
        </div>
        <span className="field__hint">{t('sshSource.keyFile.hint')}</span>
      </div>
      <SecretField
        kind="passphrase"
        value={value.passphrase ?? ''}
        hint={stored ? 'signIn.passphrase.stored' : 'sshSource.passphrase.hint'}
        onChange={(passphrase) => onChange({ ...value, passphrase })}
      />
    </>
  )
}

/** Where a Source path is on its server, as scp would put it: `user@host:/path`, or `host:/path` if the user is the SSH config's. */
function remotePath({ user, host, path: folder }: SshFilesSourceInfo, path: SourcePath) {
  return `${user ? `${user}@` : ''}${host}:${path ? `${folder === '/' ? '' : folder}/${path}` : folder}`
}

/** A file on this computer, typed or picked, the picker showing those with `extensions` first, called `filter`. */
function FileField({
  label,
  hint,
  filter,
  extensions,
  value,
  onChange
}: {
  label: MessageKey
  hint: MessageKey
  filter: MessageKey
  extensions: string[]
  value: string
  onChange(path: string): void
}) {
  const id = useId()
  const browse = async () => {
    const picked = await window.polyscope.pickFile([
      { name: t(filter), extensions },
      { name: t('network.allFiles'), extensions: ['*'] }
    ])
    if (picked) onChange(picked)
  }
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {t(label)}
      </label>
      <div className="field__row">
        <input id={id} className="field__input field__input--path" value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
        <button type="button" className="button button--quiet" onClick={browse}>
          {t('network.browse')}
        </button>
      </div>
      <span className="field__hint">{t(hint)}</span>
    </div>
  )
}

/** A PEM file of CA certificates for a Source to trust as well as the OS's own, typed or picked. */
const CaBundleField = (field: { value: string; onChange(path: string): void }) => (
  <FileField label="network.caBundle" hint="network.caBundle.hint" filter="network.caBundle.filter" extensions={['pem', 'crt', 'cer']} {...field} />
)

/** Whether a Source's server has its TLS certificate checked, which only a Source Type offering to turn it off asks. */
function VerifyTlsField({ value, onChange }: { value: boolean; onChange(verifyTls: boolean): void }) {
  return (
    <label className="field field--check">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span className="field__label">{t('network.verifyTls')}</span>
      <span className="field__hint">{t('network.verifyTls.hint')}</span>
    </label>
  )
}

/** A proxy for a Source's requests alone; blank for HTTPS_PROXY and NO_PROXY to decide. */
function ProxyField({ value, onChange }: { value: string; onChange(proxyUrl: string): void }) {
  return (
    <label className="field">
      <span className="field__label">{t('network.proxy')}</span>
      <input className="field__input field__input--path" value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} />
      <span className="field__hint">{t('network.proxy.hint')}</span>
    </label>
  )
}

type S3Settings = Extract<NewSource, { type: 's3' }>

function S3Fields({ value, onChange, update, editing }: FieldsProps<S3Settings>) {
  // A new Source is named after its bucket.
  const set = (key: keyof S3Settings, input: string) =>
    onChange(key === 'bucket' ? { ...value, bucket: input, name: nameFollowing(value.name, value.bucket, input) } : { ...value, [key]: input })
  const text = (key: keyof S3Settings, label: MessageKey, { hint, mono = false }: { hint?: MessageKey; mono?: boolean } = {}) => (
    <label className="field">
      <span className="field__label">{t(label)}</span>
      <input
        className={`field__input ${mono ? 'field__input--path' : ''}`}
        value={String(value[key] ?? '')}
        onChange={(e) => set(key, e.target.value)}
        spellCheck={false}
      />
      {hint && <span className="field__hint">{t(hint)}</span>}
    </label>
  )
  return (
    <>
      {text('host', 's3Source.host', { hint: 's3Source.host.hint', mono: true })}
      <div className="field-pair">
        {text('bucket', 's3Source.bucket', { mono: true })}
        {text('region', 's3Source.region', { mono: true })}
      </div>
      {text('prefix', 's3Source.prefix', { hint: 's3Source.prefix.hint', mono: true })}
      <label className="field field--check">
        <input type="checkbox" checked={value.pathStyle ?? false} onChange={(e) => onChange({ ...value, pathStyle: e.target.checked })} />
        <span className="field__label">{t('s3Source.pathStyle')}</span>
        <span className="field__hint">{t('s3Source.pathStyle.hint')}</span>
      </label>

      <AwsSignInFields value={value} onChange={onChange} update={update} editing={editing} />

      <CaBundleField value={value.caBundlePath ?? ''} onChange={(caBundlePath) => onChange({ ...value, caBundlePath })} />
      <VerifyTlsField value={value.verifyTls ?? true} onChange={(verifyTls) => onChange({ ...value, verifyTls })} />
      <ProxyField value={value.proxyUrl ?? ''} onChange={(proxyUrl) => onChange({ ...value, proxyUrl })} />
    </>
  )
}

/** The settings of a Source on AWS, which signs in as an S3 Source does. */
type AwsSettings = Extract<NewSource, { type: 's3' | 'cloudwatchLogs' }>

/** How a Source on AWS signs in. */
const awsAuthOf = (value: AwsSettings): AwsAuth => value.auth ?? defaultAwsAuth(value.type)

/** The way a Source on AWS signs in: typed keys, the secret one kept in the OS's secure storage, or an AWS profile. */
function AwsSignInFields<S extends AwsSettings>({ value, onChange, editing }: FieldsProps<S>) {
  const auth = awsAuthOf(value)
  // Only a secret stored for keys counts: one signing in with a profile has none.
  const stored = (editing?.type === 's3' || editing?.type === 'cloudwatchLogs') && editing.auth === 'keys' ? editing.secretKeySet : undefined
  const weakSecrets = useWeakSecrets()

  return (
    <>
      <div className="field">
        <span className="field__label" id="aws-auth-label">
          {t('awsSource.auth')}
        </span>
        <div className="segmented" role="radiogroup" aria-labelledby="aws-auth-label">
          {(['keys', 'profile'] as const satisfies AwsAuth[]).map((option) => (
            <label key={option} className="segmented__option">
              <input type="radio" name="aws-auth" value={option} checked={auth === option} onChange={() => onChange({ ...value, auth: option })} />
              {t(`awsSource.auth.${option}`)}
            </label>
          ))}
        </div>
      </div>
      {auth === 'keys' ? (
        <>
          <label className="field">
            <span className="field__label">{t('awsSource.accessKey')}</span>
            <input
              className="field__input field__input--path"
              value={value.accessKeyId ?? ''}
              onChange={(e) => onChange({ ...value, accessKeyId: e.target.value })}
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span className="field__label">{t('awsSource.secretKey')}</span>
            {/* Typed in, sent to the core once, and never shown again: the core only says whether one is stored. */}
            <input
              type="password"
              className="field__input field__input--path"
              value={value.secretAccessKey ?? ''}
              onChange={(e) => onChange({ ...value, secretAccessKey: e.target.value })}
              autoComplete="off"
              spellCheck={false}
            />
            {stored !== undefined && (
              <span className="field__hint">{t(stored ? 'awsSource.secretKey.stored' : 'awsSource.secretKey.missing')}</span>
            )}
            {weakSecrets && <span className="field__problem">{t('awsSource.secretKey.weak')}</span>}
          </label>
        </>
      ) : (
        <ProfileField value={value.profile ?? ''} onChange={(profile) => onChange({ ...value, profile })} />
      )}
    </>
  )
}

type CloudWatchLogsSettings = Extract<NewSource, { type: 'cloudwatchLogs' }>

/** The name a CloudWatch Logs Source is given from its region and prefix, like `eu-west-1 /aws/lambda/orders-`. */
const cloudWatchName = ({ region, prefix }: Pick<CloudWatchLogsSettings, 'region' | 'prefix'>) =>
  [region.trim(), prefix?.trim() ?? ''].filter(Boolean).join(' ')

function CloudWatchLogsFields({ value, onChange, update, editing }: FieldsProps<CloudWatchLogsSettings>) {
  // A new Source is named after its region and prefix.
  const set = (changes: Partial<CloudWatchLogsSettings>) => {
    const next = { ...value, ...changes }
    onChange({ ...next, name: nameFollowing(value.name, cloudWatchName(value), cloudWatchName(next)) })
  }
  // The region the profile names: signing in with keys, the default credential chain's.
  const signInProfileOf = (settings: CloudWatchLogsSettings) => (awsAuthOf(settings) === 'profile' ? (settings.profile ?? '') : '')
  const signInProfile = signInProfileOf(value)
  const profileRegion = useListing(() => core.awsProfileRegion(signInProfile), [signInProfile])
  // The region last filled in from a profile: until another is chosen, the region follows the profile.
  const [filledIn, setFilledIn] = useState<string>()
  useEffect(() => {
    const region = profileRegion.items
    if (region === null) return
    // Filled in whenever the profile's region is read, into the settings as they are by then (the profile picked since
    // has a region of its own, still to be read).
    if (region)
      update((current) => {
        if (signInProfileOf(current) !== signInProfile || (current.region && current.region !== filledIn)) return current
        const next = { ...current, region }
        return { ...next, name: nameFollowing(current.name, cloudWatchName(current), cloudWatchName(next)) }
      })
    setFilledIn(region)
  }, [profileRegion.items])
  const regionId = useId()

  return (
    <>
      <AwsSignInFields value={value} onChange={onChange} update={update} editing={editing} />
      <div className="field">
        <label className="field__label" htmlFor={regionId}>
          {t('cloudwatchSource.region')}
        </label>
        <select id={regionId} className="field__input field__select" value={value.region} onChange={(e) => set({ region: e.target.value })}>
          {!value.region && <option value="">{t('cloudwatchSource.region.choose')}</option>}
          {choicesOf([...awsRegions], value.region).map((region) => (
            <option key={region} value={region}>
              {region}
            </option>
          ))}
        </select>
        {profileRegion.items !== null && (
          <span className="field__hint">
            {profileRegion.items ? t('cloudwatchSource.region.hint', { region: profileRegion.items }) : t('cloudwatchSource.region.none')}
          </span>
        )}
      </div>
      <label className="field">
        <span className="field__label">{t('cloudwatchSource.prefix')}</span>
        <input
          className="field__input field__input--path"
          value={value.prefix ?? ''}
          placeholder="/aws/lambda/"
          onChange={(e) => set({ prefix: e.target.value })}
          spellCheck={false}
        />
        <span className="field__hint">{t('cloudwatchSource.prefix.hint')}</span>
      </label>
      <label className="field">
        <span className="field__label">{t('cloudwatchSource.endpoint')}</span>
        <input
          className="field__input field__input--path"
          value={value.endpoint ?? ''}
          onChange={(e) => onChange({ ...value, endpoint: e.target.value })}
          spellCheck={false}
        />
        <span className="field__hint">{t('cloudwatchSource.endpoint.hint')}</span>
      </label>
      <CaBundleField value={value.caBundlePath ?? ''} onChange={(caBundlePath) => onChange({ ...value, caBundlePath })} />
      <ProxyField value={value.proxyUrl ?? ''} onChange={(proxyUrl) => onChange({ ...value, proxyUrl })} />
    </>
  )
}

/** Where a CloudWatch Logs Source's node is: its region, then its log group's name and its stream's. */
function regionPath({ region, prefix }: CloudWatchLogsSourceInfo, path: SourcePath) {
  const [group, stream] = path ? path.split('/').map(cloudWatchNameOf) : []
  if (!group) return prefix ? `${region}: ${prefix}…` : region
  return `${region}: ${group}${stream ? ` ${stream}` : ''}`
}

type AzureBlobSettings = Extract<NewSource, { type: 'azureBlob' }>

/** The name an Azure Blob Storage Source is given from its account and container, like `contosologs/app`. */
const azureBlobName = ({ account, container }: Pick<AzureBlobSettings, 'account' | 'container'>) =>
  [account.trim(), container.trim()].filter(Boolean).join('/')

function AzureBlobFields({ value, onChange, editing }: FieldsProps<AzureBlobSettings>) {
  // A new Source is named after its account and container.
  const set = (changes: Partial<AzureBlobSettings>) => {
    const next = { ...value, ...changes }
    onChange({ ...next, name: nameFollowing(value.name, azureBlobName(value), azureBlobName(next)) })
  }
  const text = (key: 'account' | 'container' | 'prefix' | 'endpoint', label: MessageKey, hint?: MessageKey) => (
    <label className="field">
      <span className="field__label">{t(label)}</span>
      <input className="field__input field__input--path" value={value[key] ?? ''} onChange={(e) => set({ [key]: e.target.value })} spellCheck={false} />
      {hint && <span className="field__hint">{t(hint)}</span>}
    </label>
  )
  const auth = value.auth ?? 'connectionString'
  // Only a secret stored for the way the Source signed in when it was saved counts.
  const storedFor = (way: AzureBlobAuth) => (editing?.type === 'azureBlob' && editing.auth === way ? editing[way === 'sas' ? 'sasSet' : 'connectionStringSet'] : undefined)
  const weakSecrets = useWeakSecrets()

  // A pasted SAS URL says which account and container it's for, so they needn't be typed again.
  const setSas = (sas: string) => {
    const parsed = parseSas(sas)
    set({ sas, ...(parsed?.account && { account: parsed.account }), ...(parsed?.container && { container: parsed.container }) })
  }

  /** A secret's field: typed in, sent to the core once, and never shown again; the core only says whether one is stored. */
  const secret = (key: 'connectionString' | 'sas', onInput: (text: string) => void) => {
    const stored = storedFor(key)
    return (
      <label className="field">
        <span className="field__label">{t(`azureBlobSource.${key}`)}</span>
        <input
          type="password"
          className="field__input field__input--path"
          value={value[key] ?? ''}
          onChange={(e) => onInput(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
        <span className="field__hint">
          {t(stored === undefined ? `azureBlobSource.${key}.hint` : stored ? 'azureBlobSource.secret.stored' : `azureBlobSource.${key}.missing`)}
        </span>
        {weakSecrets && <span className="field__problem">{t('azureBlobSource.secret.weak')}</span>}
      </label>
    )
  }

  return (
    <>
      <div className="field">
        <span className="field__label" id="azure-blob-auth-label">
          {t('azureBlobSource.auth')}
        </span>
        <div className="segmented" role="radiogroup" aria-labelledby="azure-blob-auth-label">
          {(['connectionString', 'sas', 'azureCli'] as const satisfies AzureBlobAuth[]).map((option) => (
            <label key={option} className="segmented__option">
              <input type="radio" name="azure-blob-auth" value={option} checked={auth === option} onChange={() => onChange({ ...value, auth: option })} />
              {t(`azureBlobSource.auth.${option}`)}
            </label>
          ))}
        </div>
      </div>
      {auth === 'connectionString' && secret('connectionString', (connectionString) => onChange({ ...value, connectionString }))}
      {auth === 'sas' && secret('sas', setSas)}
      {auth === 'azureCli' && <p className="field__hint">{t('azureBlobSource.azureCli.hint')}</p>}
      <div className="field-pair">
        {text('account', 'azureBlobSource.account')}
        {text('container', 'azureBlobSource.container')}
      </div>
      {text('prefix', 'azureBlobSource.prefix', 'azureBlobSource.prefix.hint')}
      {/* A connection string says where the account's endpoint is itself. */}
      {auth !== 'connectionString' && text('endpoint', 'azureBlobSource.endpoint', 'azureBlobSource.endpoint.hint')}
      <CaBundleField value={value.caBundlePath ?? ''} onChange={(caBundlePath) => onChange({ ...value, caBundlePath })} />
      <ProxyField value={value.proxyUrl ?? ''} onChange={(proxyUrl) => onChange({ ...value, proxyUrl })} />
    </>
  )
}

/** Picks one of the local AWS profiles, or the default credential chain. */
function ProfileField({ value, onChange }: { value: string; onChange(profile: string): void }) {
  const [profiles, setProfiles] = useState<string[]>([])
  useEffect(() => {
    let current = true
    core.listAwsProfiles().then(
      (listed) => current && setProfiles(listed),
      () => undefined
    )
    return () => {
      current = false
    }
  }, [])
  // A profile no longer in the files stays choosable, so opening the dialog doesn't quietly change it.
  const choices = value && !profiles.includes(value) ? [value, ...profiles] : profiles

  return (
    <div className="field">
      <label className="field__label" htmlFor="aws-profile">
        {t('awsSource.profile')}
      </label>
      <select id="aws-profile" className="field__input field__select" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t('awsSource.profile.default')}</option>
        {choices.map((profile) => (
          <option key={profile} value={profile}>
            {profile}
          </option>
        ))}
      </select>
      <span className="field__hint">{t('awsSource.profile.hint')}</span>
    </div>
  )
}

type KubernetesLogsSettings = Extract<NewSource, { type: 'kubernetesLogs' }>
type KubernetesFilesSettings = Extract<NewSource, { type: 'kubernetesFiles' }>

/** Calls `list` whenever `deps` change, giving what it last listed (null while listing, or with nothing to list) or why it couldn't. */
function useListing<T>(list: () => Promise<T> | null, deps: unknown[]) {
  const [listing, setListing] = useState<{ items: T | null; problem: string | null }>({ items: null, problem: null })
  useEffect(() => {
    const listed = list()
    setListing({ items: null, problem: null })
    if (!listed) return
    let current = true
    listed.then(
      (items) => current && setListing({ items, problem: null }),
      (error) => current && setListing({ items: null, problem: describeError(error) })
    )
    return () => {
      current = false
    }
  }, deps)
  return listing
}

/** A dropdown's choices: those listed, and the current value too if it isn't among them, so opening the dialog doesn't quietly change it. */
const choicesOf = (listed: string[], value: string) => (value && !listed.includes(value) ? [value, ...listed] : listed)

/** A kubeconfig context and a namespace in its cluster, as both Kubernetes Source Types have. */
function ClusterFields<S extends KubernetesLogsSettings | KubernetesFilesSettings>({ value, onChange, update }: FieldsProps<S>) {
  // Null until the kubeconfig has been read.
  const [contexts, setContexts] = useState<KubeContext[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  // Only suggestions: a user who may not list namespaces types one in.
  const namespaces = useListing(() => (value.context ? core.listKubeNamespaces(value.context) : null), [value.context])
  const namespaceId = useId()

  /** The namespace a context fills in: its own, or `default`. */
  const namespaceOf = (context: string, listed: KubeContext[]) => listed.find((c) => c.name === context)?.namespace ?? 'default'

  /** The settings with `namespace` in them: a new Log Source is named after its namespace, a Files Source after its Workload. */
  const withNamespace = (settings: S, namespace: string): S => ({
    ...settings,
    namespace,
    name: settings.type === 'kubernetesLogs' ? nameFollowing(settings.name, settings.namespace, namespace) : settings.name
  })

  /** `settings` on another context, its namespace filled in unless the one there was typed rather than filled in from the last context. */
  const picked = (settings: S, context: string, listed: KubeContext[]) => {
    const typed = settings.namespace.trim() && settings.namespace !== namespaceOf(settings.context, listed)
    return withNamespace({ ...settings, context }, typed ? settings.namespace : namespaceOf(context, listed))
  }
  const pick = (context: string) => onChange(picked(value, context, contexts ?? []))

  useEffect(() => {
    let current = true
    core.listKubeContexts().then(
      (listed) => {
        if (!current) return
        setContexts(listed)
        // A new Source starts on the kubeconfig's current context, as kubectl would, unless one was picked meanwhile;
        // filled into the settings as they are by now, with whatever was typed while the kubeconfig was read.
        const currentContext = listed.find((c) => c.current)
        if (currentContext) update((settings) => (settings.context ? settings : picked(settings, currentContext.name, listed)))
      },
      (error) => {
        if (!current) return
        setContexts([])
        setProblem(describeError(error))
      }
    )
    return () => {
      current = false
    }
    // Read once, when the fields appear.
  }, [])

  const choices = choicesOf(contexts?.map((c) => c.name) ?? [], value.context)

  return (
    <>
      <div className="field">
        <label className="field__label" htmlFor="kubernetes-context">
          {t('kubernetesSource.context')}
        </label>
        <select id="kubernetes-context" className="field__input field__select" value={value.context} onChange={(e) => pick(e.target.value)}>
          {!value.context && <option value="">{t('kubernetesSource.context.choose')}</option>}
          {choices.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <span className="field__hint">
          {problem ?? t(contexts?.length === 0 ? 'kubernetesSource.context.none' : 'kubernetesSource.context.hint')}
        </span>
      </div>
      <div className="field">
        <label className="field__label" htmlFor={namespaceId}>
          {t('kubernetesSource.namespace')}
        </label>
        <ComboBox
          id={namespaceId}
          className="field__input--path"
          value={value.namespace}
          options={namespaces.items ?? []}
          onChange={(namespace) => onChange(withNamespace(value, namespace))}
        />
        <span className="field__hint">
          {t(value.type === 'kubernetesFiles' ? 'kubernetesFilesSource.namespace.hint' : 'kubernetesSource.namespace.hint')}
        </span>
      </div>
    </>
  )
}

const KubernetesLogsFields = (props: FieldsProps<KubernetesLogsSettings>) => <ClusterFields {...props} />

/** A Workload's value in the Workload dropdown, which lists every kind: its kind and name. */
const workloadKey = ({ kind, name }: { kind: FilesWorkloadKind; name: string }) => `${kind}/${name}`

function KubernetesFilesFields({ value, onChange, update }: FieldsProps<KubernetesFilesSettings>) {
  const { context, namespace, workloadKind, workloadName } = value
  const workloads = useListing(() => (context && namespace.trim() ? core.listKubeWorkloads(context, namespace.trim()) : null), [context, namespace])
  const listed = workloads.items ?? []
  const selected = listed.find((workload) => workload.kind === workloadKind && workload.name === workloadName)
  // The chosen Workload stays a choice even when it isn't listed, so opening the dialog doesn't quietly change it.
  const choices = workloadName && !selected ? [{ kind: workloadKind, name: workloadName, mountPaths: [] }, ...listed] : listed
  const workloadHint = workloads.problem ?? (workloads.items?.length === 0 ? t('kubernetesFilesSource.workload.none', { namespace }) : null)
  const pathId = useId()
  // A new Source is named after its Workload.
  const withWorkload = (kind: FilesWorkloadKind, name: string) =>
    onChange({ ...value, workloadKind: kind, workloadName: name, name: nameFollowing(value.name, workloadName, name) })

  return (
    <>
      <ClusterFields value={value} onChange={onChange} update={update} />
      {workloads.problem ? (
        // Can't be listed, say for lack of permission: its kind picked and its name typed in instead.
        <div className="field-pair">
          <div className="field">
            <label className="field__label" htmlFor="kubernetes-workload-kind">
              {t('kubernetesFilesSource.workloadKind')}
            </label>
            <select
              id="kubernetes-workload-kind"
              className="field__input field__select"
              value={workloadKind}
              onChange={(e) => onChange({ ...value, workloadKind: e.target.value as FilesWorkloadKind })}
            >
              {filesWorkloadKinds.map((option) => (
                <option key={option} value={option}>
                  {t(`workloadKind.${option}`)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="kubernetes-workload">
              {t('kubernetesFilesSource.workload')}
            </label>
            <input
              id="kubernetes-workload"
              className="field__input field__input--path"
              value={workloadName}
              onChange={(e) => withWorkload(workloadKind, e.target.value)}
              spellCheck={false}
            />
          </div>
        </div>
      ) : (
        <div className="field">
          <label className="field__label" htmlFor="kubernetes-workload">
            {t('kubernetesFilesSource.workload')}
          </label>
          <select
            id="kubernetes-workload"
            className="field__input field__select"
            value={workloadName ? workloadKey({ kind: workloadKind, name: workloadName }) : ''}
            onChange={(e) => {
              const workload = choices.find((choice) => workloadKey(choice) === e.target.value)
              if (workload) withWorkload(workload.kind, workload.name)
            }}
          >
            {!workloadName && (
              <option value="">{t(workloads.items ? 'kubernetesFilesSource.workload.choose' : 'kubernetesFilesSource.workload.loading')}</option>
            )}
            {filesWorkloadKinds.map((kind) => {
              const ofKind = choices.filter((choice) => choice.kind === kind)
              return (
                ofKind.length > 0 && (
                  <optgroup key={kind} label={t(`workloadGroup.${kind}`)}>
                    {ofKind.map((workload) => (
                      <option key={workloadKey(workload)} value={workloadKey(workload)}>
                        {workload.name}
                      </option>
                    ))}
                  </optgroup>
                )
              )
            })}
          </select>
        </div>
      )}
      {workloadHint && <span className="field__hint">{workloadHint}</span>}
      <div className="field">
        <label className="field__label" htmlFor={pathId}>
          {t('kubernetesFilesSource.path')}
        </label>
        {/* Only suggestions: where the Workload's volumes are mounted. Any folder can be typed in. */}
        <ComboBox
          id={pathId}
          className="field__input--path"
          value={value.path}
          placeholder="/var/log"
          options={selected?.mountPaths ?? []}
          onChange={(path) => onChange({ ...value, path })}
        />
        <span className="field__hint">{t('kubernetesFilesSource.path.hint')}</span>
      </div>
    </>
  )
}

type DockerLogsSettings = Extract<NewSource, { type: 'dockerLogs' }>

/** The name a Docker Logs Source is given from its context: Docker, for the default one. */
const dockerName = (context: string) => (context === defaultDockerContext ? t('dockerSource.defaultName') : context)

function DockerLogsFields({ value, onChange, update, editing }: FieldsProps<DockerLogsSettings>) {
  const context = value.context || defaultDockerContext
  const contexts = useListing(() => core.listDockerContexts(), [])
  const listed = contexts.items ?? []
  // A context no longer in the CLI's config stays a choice, so opening the dialog doesn't quietly change it.
  const choices = choicesOf(
    listed.map((c) => c.name).filter((name) => name !== defaultDockerContext),
    context === defaultDockerContext ? '' : context
  )
  const chosen = listed.find((c) => c.name === context)
  const current = listed.find((c) => c.current)
  // Signing in only matters to an engine reached over SSH: the context's, or for the default, the current one's.
  const overSsh = (context === defaultDockerContext ? current : chosen)?.host.startsWith('ssh://') ?? false
  // A new Source is named after its context.
  useEffect(() => {
    if (!value.name.trim()) onChange({ ...value, name: dockerName(context) })
    // Named once, when the fields appear.
  }, [])

  const pick = (picked: string) => onChange({ ...value, context: picked, name: nameFollowing(value.name, dockerName(context), dockerName(picked)) })

  const hint =
    contexts.problem ??
    (context === defaultDockerContext
      ? t(current ? 'dockerSource.context.default.current' : 'dockerSource.context.hint', { context: current?.name ?? '' })
      : chosen
        ? t('dockerSource.context.host', { host: chosen.host })
        : contexts.items && t('dockerSource.context.missing'))

  return (
    <>
      <div className="field">
        <label className="field__label" htmlFor="docker-context">
          {t('dockerSource.context')}
        </label>
        <select id="docker-context" className="field__input field__select" value={context} onChange={(e) => pick(e.target.value)}>
          <option value={defaultDockerContext}>{t('dockerSource.context.default')}</option>
          {choices.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <span className="field__hint">{hint}</span>
      </div>
      {overSsh && <SshSignInFields value={value} onChange={onChange} update={update} editing={editing} />}
    </>
  )
}

/** Where a Docker Logs Source's node is: its context, then its container's name, which is how `docker logs` knows it. */
function enginePath({ context }: DockerLogsSourceInfo, path: SourcePath) {
  if (!path) return context
  if (path === dockerStandaloneGroup) return `${context}: ${t('dockerGroup.standalone')}`
  const segments = path.split('/')
  return `${context}: ${segments[0] === dockerStandaloneGroup || segments.length === 3 ? segments.at(-1) : path}`
}

type SystemdJournalSettings = Extract<NewSource, { type: 'systemdJournal' }>

/** The name a systemd Journal Source is given from its target: This machine, or its host. */
const journalName = ({ target, host = '' }: Pick<SystemdJournalSettings, 'target' | 'host'>) =>
  target === 'ssh' ? host.trim() : t('journalSource.defaultName')

/**
 * Whose journal a systemd Journal Source reads: this machine's, offered only on Linux, or a host's over SSH, set up as an
 * SSH Files Source's server is.
 */
function SystemdJournalFields({ value, onChange, update, editing }: FieldsProps<SystemdJournalSettings>) {
  const target = value.target ?? 'thisMachine'
  // The OS the core runs on: this machine is offered only on Linux (and until it's known), and one already reading it stays offered.
  const platform = useListing(() => core.platform(), []).items
  const offersThisMachine = platform === null || platform === 'linux' || (editing?.type === 'systemdJournal' && editing.target === 'thisMachine')
  // A new Source is named after its target.
  const changed = (settings: SystemdJournalSettings, changes: Partial<SystemdJournalSettings>) => {
    const next = { ...settings, ...changes }
    return { ...next, name: nameFollowing(settings.name, journalName(settings), journalName(next)) }
  }
  const set = (changes: Partial<SystemdJournalSettings>) => onChange(changed(value, changes))
  useEffect(() => {
    if (!value.name.trim()) onChange({ ...value, name: journalName(value) })
    // Named once, when the fields appear.
  }, [])
  // Off Linux, a new Source reads a host's journal: this machine has none. Applied to the settings as they are once the
  // OS is known.
  useEffect(() => {
    if (platform && !offersThisMachine)
      update((current) => ((current.target ?? 'thisMachine') === 'thisMachine' ? changed(current, { target: 'ssh' }) : current))
  }, [platform])

  return (
    <>
      <div className="field">
        <span className="field__label" id="journal-target-label">
          {t('journalSource.target')}
        </span>
        <div className="segmented" role="radiogroup" aria-labelledby="journal-target-label">
          {(['thisMachine', 'ssh'] as const satisfies JournalTarget[])
            .filter((option) => option === 'ssh' || offersThisMachine)
            .map((option) => (
              <label key={option} className="segmented__option">
                <input type="radio" name="journal-target" value={option} checked={target === option} onChange={() => set({ target: option })} />
                {t(`journalSource.target.${option}`)}
              </label>
            ))}
        </div>
        <span className="field__hint">{t(`journalSource.target.${target}.hint`)}</span>
      </div>
      {target === 'ssh' && (
        <>
          <SshServerFields value={value} onChange={onChange} set={set} />
          <SshSignInFields value={value} onChange={onChange} update={update} editing={editing} />
        </>
      )}
    </>
  )
}

/** Where a systemd Journal Source's unit is: its machine (or host, as ssh would name it), then the unit's name, which is how journalctl knows it. */
function unitPath({ target, user, host }: SystemdJournalSourceInfo, path: SourcePath) {
  const machine = target === 'ssh' ? `${user ? `${user}@` : ''}${host}` : t('journalSource.target.thisMachine')
  return path ? `${machine}: ${path}` : machine
}

type IbmMqSettings = Extract<NewSource, { type: 'ibmMq' }>
type SolaceSettings = Extract<NewSource, { type: 'solace' }>

/** How a Message Source signs in to its broker, whichever of its addresses that's for. */
type BrokerSignIn = Pick<NewSolaceMessaging, 'auth' | 'user' | 'password' | 'certFile' | 'keyFile' | 'passphrase'>

/** How to sign in to a broker: a password or a client certificate. `stored` is what's stored for it, if it's a Source being edited. */
function BrokerSignInFields({
  value,
  onChange,
  stored,
  hint,
  user = 'messageSource.user',
  password
}: {
  value: BrokerSignIn
  onChange(changes: BrokerSignIn): void
  stored?: { auth: BrokerAuth; passwordSet: boolean; passphraseSet: boolean }
  hint: MessageKey
  user?: MessageKey
  password?: MessageKey
}) {
  const id = useId()
  const auth = value.auth ?? 'password'
  // Only a secret stored for the way it signs in counts.
  const isStored = stored?.auth === auth && (auth === 'password' ? stored.passwordSet : stored.passphraseSet)
  return (
    <>
      <div className="field">
        <span className="field__label" id={id}>
          {t('messageSource.auth')}
        </span>
        <div className="segmented" role="radiogroup" aria-labelledby={id}>
          {(['password', 'certificate'] as const satisfies BrokerAuth[]).map((option) => (
            <label key={option} className="segmented__option">
              <input type="radio" name={`${id}-auth`} value={option} checked={auth === option} onChange={() => onChange({ auth: option })} />
              {t(`messageSource.auth.${option}`)}
            </label>
          ))}
        </div>
        <span className="field__hint">{t(hint)}</span>
      </div>
      {auth === 'password' ? (
        <>
          <TextField label={user} value={value.user ?? ''} onChange={(user) => onChange({ user })} />
          <SecretField
            kind="password"
            {...(password && { label: password })}
            value={value.password ?? ''}
            hint={stored && (isStored ? 'signIn.password.stored' : 'signIn.password.missing')}
            onChange={(password) => onChange({ password })}
          />
        </>
      ) : (
        <>
          <FileField
            label="messageSource.certFile"
            hint="messageSource.certFile.hint"
            filter="messageSource.certFile.filter"
            extensions={['pem', 'crt', 'cer', 'p12', 'pfx']}
            value={value.certFile ?? ''}
            onChange={(certFile) => onChange({ certFile })}
          />
          <FileField
            label="messageSource.keyFile"
            hint="messageSource.keyFile.hint"
            filter="messageSource.keyFile.filter"
            extensions={['pem', 'key']}
            value={value.keyFile ?? ''}
            onChange={(keyFile) => onChange({ keyFile })}
          />
          <SecretField
            kind="passphrase"
            value={value.passphrase ?? ''}
            hint={isStored ? 'signIn.passphrase.stored' : 'messageSource.passphrase.hint'}
            onChange={(passphrase) => onChange({ passphrase })}
          />
        </>
      )}
    </>
  )
}

/** What a Message Source trusts of its broker. */
function BrokerTrustFields({ value, onChange }: { value: IbmMqSettings | SolaceSettings; onChange(changes: { caBundlePath?: string; verifyTls?: boolean }): void }) {
  return (
    <>
      <CaBundleField value={value.caBundlePath ?? ''} onChange={(caBundlePath) => onChange({ caBundlePath })} />
      <VerifyTlsField value={value.verifyTls ?? true} onChange={(verifyTls) => onChange({ verifyTls })} />
    </>
  )
}

/** The queue manager an IBM MQ Source shows, the mqweb server it's reached through, and how to sign in to it. */
function IbmMqFields({ value, onChange, editing }: FieldsProps<IbmMqSettings>) {
  const set = (changes: Partial<IbmMqSettings>) => onChange({ ...value, ...changes })
  return (
    <>
      <TextField label="ibmMqSource.host" hint="ibmMqSource.host.hint" value={value.host} onChange={(host) => set({ host })} />
      {/* A new Source is named after its queue manager. */}
      <TextField
        label="ibmMqSource.queueManager"
        value={value.queueManager}
        onChange={(queueManager) => set({ queueManager, name: nameFollowing(value.name, value.queueManager.trim(), queueManager.trim()) })}
      />
      <BrokerSignInFields value={value} onChange={set} hint="ibmMqSource.auth.hint" {...(editing?.type === 'ibmMq' && { stored: editing })} />
      <BrokerTrustFields value={value} onChange={set} />
      <ProxyField value={value.proxyUrl ?? ''} onChange={(proxyUrl) => set({ proxyUrl })} />
    </>
  )
}

/** Whether Settings says where Solace's client is; undefined until that's known. */
function useSolaceClientSet() {
  const [isSet, setIsSet] = useState<boolean>()
  useEffect(() => {
    const show = ({ solclientjsPath }: Settings) => setIsSet(solclientjsPath !== '')
    void core.getSettings().then(show)
    return core.onSettingsChanged(show)
  }, [])
  return isSet
}

/** Names typed one to a line. */
function LinesField({ label, hint, value, onChange }: { label: MessageKey; hint: MessageKey; value: string[]; onChange(value: string[]): void }) {
  const id = useId()
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {t(label)}
      </label>
      <textarea
        id={id}
        className="field__input field__input--path field__input--lines"
        rows={4}
        value={value.join('\n')}
        onChange={(e) => onChange(e.target.value.split('\n'))}
        spellCheck={false}
      />
      <span className="field__hint">{t(hint)}</span>
    </div>
  )
}

/** The Message VPN a Solace Source shows, how it knows its Queues, how it signs in to Peek them and Follow Topic Subscriptions, and those it has saved. */
function SolaceFields({ value, onChange, editing }: FieldsProps<SolaceSettings>) {
  const queuesId = useId()
  const clientSet = useSolaceClientSet()
  const queueList = value.queueList ?? 'semp'
  const messaging = value.messaging ?? { host: '' }
  const stored = editing?.type === 'solace' ? editing : undefined
  const set = (changes: Partial<SolaceSettings>) => onChange({ ...value, ...changes })
  const setMessaging = (changes: Partial<NewSolaceMessaging>) => set({ messaging: { ...messaging, ...changes } })
  return (
    <>
      {/* A new Source is named after its Message VPN. */}
      <TextField
        label="solaceSource.messageVpn"
        value={value.messageVpn}
        onChange={(messageVpn) => set({ messageVpn, name: nameFollowing(value.name, value.messageVpn.trim(), messageVpn.trim()) })}
      />
      <div className="field">
        <span className="field__label" id={queuesId}>
          {t('solaceSource.queueList')}
        </span>
        <div className="segmented" role="radiogroup" aria-labelledby={queuesId}>
          {(['semp', 'named'] as const satisfies SolaceQueueList[]).map((option) => (
            <label key={option} className="segmented__option">
              <input type="radio" name={queuesId} value={option} checked={queueList === option} onChange={() => set({ queueList: option })} />
              {t(`solaceSource.queueList.${option}`)}
            </label>
          ))}
        </div>
        <span className="field__hint">{t(`solaceSource.queueList.${queueList}.hint`)}</span>
      </div>
      {queueList === 'semp' ? (
        <>
          <TextField label="solaceSource.host" hint="solaceSource.host.hint" value={value.host} onChange={(host) => set({ host })} />
          <BrokerSignInFields value={value} onChange={set} hint="solaceSource.auth.hint" {...(stored?.queueList === 'semp' && { stored })} />
        </>
      ) : (
        <LinesField label="solaceSource.queueNames" hint="solaceSource.queueNames.hint" value={value.queueNames ?? []} onChange={(queueNames) => set({ queueNames })} />
      )}
      <fieldset className="field-group">
        <legend className="field-group__title">{t('solaceSource.messaging')}</legend>
        <p className="field__hint">{t(queueList === 'semp' ? 'solaceSource.messaging.optional' : 'solaceSource.messaging.needed')}</p>
        {clientSet === false && <p className={queueList === 'named' ? 'field__problem' : 'field__hint'}>{t(`solaceSource.clientMissing.${queueList}`)}</p>}
        <TextField label="solaceSource.messagingHost" hint="solaceSource.messagingHost.hint" value={messaging.host} onChange={(host) => setMessaging({ host })} />
        <BrokerSignInFields
          value={messaging}
          onChange={setMessaging}
          hint="solaceSource.messaging.auth.hint"
          user="solaceSource.clientUsername"
          password="solaceSource.clientPassword"
          {...(stored?.messaging && { stored: stored.messaging })}
        />
        <LinesField label="solaceSource.topics" hint="solaceSource.topics.hint" value={value.topics ?? []} onChange={(topics) => set({ topics })} />
      </fieldset>
      <BrokerTrustFields value={value} onChange={set} />
      {queueList === 'semp' && <ProxyField value={value.proxyUrl ?? ''} onChange={(proxyUrl) => set({ proxyUrl })} />}
    </>
  )
}

/** Where a Message Source's node or Message is: `broker`, the part of its broker the Source shows, then its Queue's name, and a Message's ID, or its Topic Subscription, whose caught Messages are under it. */
function queuePath(broker: string, path: SourcePath) {
  if (!path) return broker
  const message = messageAt(path)
  if (message) return `${broker}: ${queueNameOf(message.queuePath)} ${message.messageId}`
  const topic = topicOf(path) ?? topicOf(path.slice(0, path.lastIndexOf('/')))
  if (topic !== undefined) return `${broker}: ${topic}`
  return `${broker}: ${queueNameOf(path) ?? t(path === topicsPath ? 'messageGroup.topics' : 'messageGroup.queues')}`
}

/** Where a Source path is in its bucket, as an `s3://` URL. */
function objectUrl({ bucket, prefix }: S3SourceInfo, path: SourcePath) {
  return `s3://${bucket}/${[prefix, path].filter(Boolean).join('/')}`
}

/** Where a Source path is: its account and container, then the blob's name. */
function blobPath({ account, container, prefix }: AzureBlobSourceInfo, path: SourcePath) {
  return [account, container, prefix, path].filter(Boolean).join('/')
}

/**
 * Where a Kubernetes Files entry is: its pod, then the rest of its path under the Source's folder. (With several
 * containers, the first segment after the pod is the container's name; the path alone doesn't say which it is.)
 */
function containerPath({ context, namespace, workloadName, path: folder }: KubernetesFilesSourceInfo, path: SourcePath) {
  const [pod, ...rest] = path ? path.split('/') : []
  if (!pod) return `${context}: ${namespace}/${workloadName} ${folder}`
  return `${context}: ${namespace}/${pod} ${[folder === '/' ? '' : folder, ...rest].join('/') || '/'}`
}

/** The settings every Message Source has, not filled in yet. */
const blankBroker = () => ({
  name: '',
  host: '',
  auth: 'password' as const,
  user: '',
  password: '',
  certFile: '',
  keyFile: '',
  passphrase: '',
  verifyTls: true,
  caBundlePath: '',
  proxyUrl: ''
})

/** How a Solace Source Peeks, not filled in yet: left so, it only lists its Queues. */
const blankMessaging = (): NewSolaceMessaging => ({ host: '', auth: 'password', user: '', password: '', certFile: '', keyFile: '', passphrase: '' })

/** An existing Message Source's: all but the password or passphrase, which the renderer never has: left blank, the stored one stays. */
const brokerSettingsOf = ({ name, host, auth, user, certFile, keyFile, verifyTls, caBundlePath, proxyUrl }: Omit<IbmMqSourceInfo, 'type' | 'queueManager'>) => ({
  name,
  host,
  auth,
  user,
  password: '',
  certFile,
  keyFile,
  passphrase: '',
  verifyTls,
  caBundlePath,
  proxyUrl
})

export const sourceTypeUi: SourceTypeUis = {
  local: {
    label: 'sourceType.local',
    hint: 'sourceType.local.hint',
    Icon: HardDriveIcon,
    blank: () => ({ type: 'local', name: '', rootPath: '', showHidden: true }),
    settingsOf: (source) => ({ type: 'local', name: source.name, rootPath: source.rootPath, showHidden: source.showHidden }),
    fullPath: (source, path) => pathOnDisk(source.rootPath, path),
    Fields: LocalFields
  },
  sshFiles: {
    label: 'sourceType.sshFiles',
    hint: 'sourceType.sshFiles.hint',
    Icon: TerminalIcon,
    // The agent first: it signs in without Polyscope holding a key or password.
    blank: () => ({ type: 'sshFiles', name: '', host: '', user: '', path: '', auth: 'agent', keyFile: '', passphrase: '', password: '' }),
    // Everything but the passphrase or password, which the renderer never has: left blank, the stored one stays.
    settingsOf: ({ name, host, port, user, path, auth, keyFile }) => ({
      type: 'sshFiles',
      name,
      host,
      ...(port !== undefined && { port }),
      user,
      path,
      auth,
      keyFile,
      passphrase: '',
      password: ''
    }),
    fullPath: remotePath,
    Fields: SshFields
  },
  s3: {
    label: 'sourceType.s3',
    hint: 'sourceType.s3.hint',
    Icon: BucketIcon,
    blank: () => ({
      type: 's3',
      name: '',
      host: '',
      bucket: '',
      prefix: '',
      region: '',
      pathStyle: true,
      auth: 'keys',
      accessKeyId: '',
      secretAccessKey: '',
      profile: '',
      verifyTls: true,
      caBundlePath: '',
      proxyUrl: ''
    }),
    // Everything but the secret key, which the renderer never has: left blank, the stored one stays.
    settingsOf: ({ id: _, environmentId: __, secretKeySet: ___, ...settings }) => ({ ...settings, secretAccessKey: '' }),
    fullPath: objectUrl,
    Fields: S3Fields
  },
  azureBlob: {
    label: 'sourceType.azureBlob',
    hint: 'sourceType.azureBlob.hint',
    Icon: BlobStorageIcon,
    blank: () => ({
      type: 'azureBlob',
      name: '',
      account: '',
      container: '',
      prefix: '',
      endpoint: '',
      auth: 'connectionString',
      connectionString: '',
      sas: '',
      caBundlePath: '',
      proxyUrl: ''
    }),
    // Everything but the connection string or SAS, which the renderer never has: left blank, the stored one stays.
    settingsOf: ({ name, account, container, prefix, endpoint, auth, caBundlePath, proxyUrl }) => ({
      type: 'azureBlob',
      name,
      account,
      container,
      prefix,
      endpoint,
      auth,
      connectionString: '',
      sas: '',
      caBundlePath,
      proxyUrl
    }),
    fullPath: blobPath,
    Fields: AzureBlobFields
  },
  kubernetesFiles: {
    label: 'sourceType.kubernetesFiles',
    hint: 'sourceType.kubernetesFiles.hint',
    Icon: KubernetesFilesIcon,
    blank: () => ({ type: 'kubernetesFiles', name: '', context: '', namespace: '', workloadKind: 'Deployment', workloadName: '', path: '' }),
    settingsOf: ({ name, context, namespace, workloadKind, workloadName, path }) => ({
      type: 'kubernetesFiles',
      name,
      context,
      namespace,
      workloadKind,
      workloadName,
      path
    }),
    fullPath: containerPath,
    Fields: KubernetesFilesFields
  },
  kubernetesLogs: {
    label: 'sourceType.kubernetesLogs',
    hint: 'sourceType.kubernetesLogs.hint',
    Icon: KubernetesLogsIcon,
    blank: () => ({ type: 'kubernetesLogs', name: '', context: '', namespace: '' }),
    settingsOf: ({ name, context, namespace }) => ({ type: 'kubernetesLogs', name, context, namespace }),
    fullPath: ({ context, namespace }, path) => `${context}: ${namespace}${path ? `/${path}` : ''}`,
    Fields: KubernetesLogsFields
  },
  dockerLogs: {
    label: 'sourceType.dockerLogs',
    hint: 'sourceType.dockerLogs.hint',
    Icon: DockerLogsIcon,
    // As for SSH Files, the agent first, for an ssh:// context.
    blank: () => ({ type: 'dockerLogs', name: '', context: defaultDockerContext, auth: 'agent', keyFile: '', passphrase: '', password: '' }),
    // Everything but the passphrase or password, which the renderer never has: left blank, the stored one stays.
    settingsOf: ({ name, context, auth, keyFile }) => ({ type: 'dockerLogs', name, context, auth, keyFile, passphrase: '', password: '' }),
    fullPath: enginePath,
    Fields: DockerLogsFields
  },
  cloudwatchLogs: {
    label: 'sourceType.cloudwatchLogs',
    hint: 'sourceType.cloudwatchLogs.hint',
    Icon: CloudWatchLogsIcon,
    // A profile first: most who read CloudWatch already sign in to AWS with one, SSO ones included.
    blank: () => ({
      type: 'cloudwatchLogs',
      name: '',
      region: '',
      prefix: '',
      auth: 'profile',
      accessKeyId: '',
      secretAccessKey: '',
      profile: '',
      endpoint: '',
      caBundlePath: '',
      proxyUrl: ''
    }),
    // Everything but the secret key, which the renderer never has: left blank, the stored one stays.
    settingsOf: ({ name, region, prefix, auth, accessKeyId, profile, endpoint, caBundlePath, proxyUrl }) => ({
      type: 'cloudwatchLogs',
      name,
      region,
      prefix,
      auth,
      accessKeyId,
      secretAccessKey: '',
      profile,
      endpoint,
      caBundlePath,
      proxyUrl
    }),
    fullPath: regionPath,
    Fields: CloudWatchLogsFields
  },
  systemdJournal: {
    label: 'sourceType.systemdJournal',
    hint: 'sourceType.systemdJournal.hint',
    Icon: SystemdJournalIcon,
    // This machine first, where it's offered; as for Docker's ssh:// contexts, the agent first over SSH.
    blank: () => ({ type: 'systemdJournal', name: '', target: 'thisMachine', host: '', user: '', auth: 'agent', keyFile: '', passphrase: '', password: '' }),
    // Everything but the passphrase or password, which the renderer never has: left blank, the stored one stays.
    settingsOf: ({ name, target, host, port, user, auth, keyFile }) => ({
      type: 'systemdJournal',
      name,
      target,
      host,
      ...(port !== undefined && { port }),
      user,
      auth,
      keyFile,
      passphrase: '',
      password: ''
    }),
    fullPath: unitPath,
    Fields: SystemdJournalFields
  },
  ibmMq: {
    label: 'sourceType.ibmMq',
    hint: 'sourceType.ibmMq.hint',
    Icon: IbmMqIcon,
    blank: () => ({ type: 'ibmMq', queueManager: '', ...blankBroker() }),
    settingsOf: (source) => ({ type: 'ibmMq', queueManager: source.queueManager, ...brokerSettingsOf(source) }),
    fullPath: ({ queueManager }: IbmMqSourceInfo, path) => queuePath(queueManager, path),
    Fields: IbmMqFields
  },
  solace: {
    label: 'sourceType.solace',
    hint: 'sourceType.solace.hint',
    Icon: SolaceIcon,
    blank: () => ({ type: 'solace', messageVpn: '', queueList: 'semp', queueNames: [], topics: [], messaging: blankMessaging(), ...blankBroker() }),
    settingsOf: ({ messageVpn, queueList, queueNames, topics, messaging, ...source }) => ({
      type: 'solace',
      messageVpn,
      queueList,
      queueNames,
      topics,
      messaging: { ...blankMessaging(), ...(messaging && { host: messaging.host, auth: messaging.auth, user: messaging.user, certFile: messaging.certFile, keyFile: messaging.keyFile }) },
      ...brokerSettingsOf(source)
    }),
    fullPath: ({ messageVpn }: SolaceSourceInfo, path) => queuePath(messageVpn, path),
    Fields: SolaceFields
  }
}

/** Looks up a Source Type's UI without narrowing on the type first. */
export const uiFor = (type: SourceTypeId) => sourceTypeUi[type] as unknown as SourceTypeUi<NewSource, SourceInfo>
