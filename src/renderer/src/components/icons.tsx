import { useId, type ReactNode, type SVGProps } from 'react'

// 16px line icons drawn on a 16-unit grid; stroke follows currentColor.
const base: SVGProps<SVGSVGElement> = {
  width: 16,
  height: 16,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.25,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false
}

export const ChevronIcon = () => (
  <svg {...base}>
    <path d="M6 4l4 4-4 4" />
  </svg>
)

export const FileIcon = () => (
  <svg {...base}>
    <path d="M9.25 1.75H4.5c-.4 0-.75.35-.75.75v11c0 .4.35.75.75.75h7c.4 0 .75-.35.75-.75V4.75z" />
    <path d="M9.25 1.75v3h3" />
  </svg>
)

export const HardDriveIcon = () => (
  <svg {...base}>
    <rect x="1.75" y="8.75" width="12.5" height="4.5" rx="1" />
    <path d="M1.75 9.75l1.9-5.4c.1-.3.4-.6.8-.6h7.1c.4 0 .7.3.8.6l1.9 5.4" />
    <path d="M11.5 11h.01M9.5 11h.01" strokeWidth={1.75} />
  </svg>
)

/** A terminal window with a prompt, for a folder on a server reached over SSH. */
export const TerminalIcon = () => (
  <svg {...base}>
    <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.25" />
    <path d="M4.5 6.25l2 1.75-2 1.75" />
    <path d="M8.5 10.25h3" />
  </svg>
)

/** A generic bucket: an open-topped pail, for S3-compatible storage (never the AWS logo). */
export const BucketIcon = () => (
  <svg {...base}>
    <ellipse cx="8" cy="3.75" rx="5.5" ry="1.75" />
    <path d="M2.5 3.75l1.35 9.1c.1.7 1.95 1.4 4.15 1.4s4.05-.7 4.15-1.4l1.35-9.1" />
    <path d="M3.1 7.75c.9.6 2.8 1 4.9 1s4-.4 4.9-1" />
  </svg>
)

/** A cloud over a stored disc, for Azure Blob Storage (never the Azure logo). */
export const BlobStorageIcon = () => (
  <svg {...base}>
    <path d="M4.5 8.5a2.5 2.5 0 0 1 .3-5 3.5 3.5 0 0 1 6.6 1A2 2 0 0 1 11.5 8.5z" />
    <ellipse cx="8" cy="10.75" rx="3.5" ry="1.25" />
    <path d="M4.5 10.75v2.5c0 .7 1.55 1.25 3.5 1.25s3.5-.55 3.5-1.25v-2.5" />
  </svg>
)

/**
 * The Kubernetes wheel, a heptagon round a seven-spoked helm, with an overlay in its lower right corner cut out
 * of the wheel so the two don't run together.
 */
function KubernetesWheel({ children }: { children: ReactNode }) {
  const mask = useId()
  return (
    <svg {...base}>
      <mask id={mask}>
        <rect width="16" height="16" fill="white" />
        <rect x="8.25" y="8.25" width="8" height="8" rx="1" fill="black" />
      </mask>
      <g mask={`url(#${mask})`}>
        <path d="M6.25 0.75L10.55 2.82L11.61 7.47L8.64 11.21L3.86 11.21L0.89 7.47L1.95 2.82z" />
        <circle cx="6.25" cy="6.25" r="1.1" />
        <path d="M6.25 5.15L6.25 2.35M7.11 5.56L9.30 3.82M7.32 6.49L10.05 7.12M6.73 7.24L7.94 9.76M5.77 7.24L4.56 9.76M5.18 6.49L2.45 7.12M5.39 5.56L3.20 3.82" />
      </g>
      {children}
    </svg>
  )
}

/** The Kubernetes wheel with a file over it, for Kubernetes Files. */
export const KubernetesFilesIcon = () => (
  <KubernetesWheel>
    <path d="M12.75 9.5H10.25v5.75h4.5V11.5z" />
    <path d="M12.75 9.5v2h2" />
  </KubernetesWheel>
)

/** The Kubernetes wheel with lines of log over it, for Kubernetes Logs. */
export const KubernetesLogsIcon = () => (
  <KubernetesWheel>
    <path d="M9.75 10.25h5M9.75 12.5h5M9.75 14.75h3" />
  </KubernetesWheel>
)

/** Crates stacked on a hull, as Docker's whale carries them, for Docker Logs. */
export const DockerLogsIcon = () => (
  <svg {...base}>
    <path d="M2.75 6.25h3v3h-3zM5.75 6.25h3v3h-3zM8.75 6.25h3v3h-3zM5.75 3.25h3v3h-3z" />
    <path d="M1.25 9.25h13c-.6 2.9-3.1 4.5-6.5 4.5s-5.9-1.6-6.5-4.5z" />
  </svg>
)

/** A shipping container, ribbed, for a Docker container. */
export const ContainerIcon = () => (
  <svg {...base}>
    <rect x="1.75" y="4.25" width="12.5" height="7.5" rx=".75" />
    <path d="M5 6.25v3.5M8 6.25v3.5M11 6.25v3.5" />
  </svg>
)

/** A cloud with lines of log under it, for CloudWatch Logs (never the AWS logo). */
export const CloudWatchLogsIcon = () => (
  <svg {...base}>
    <path d="M4.5 8.25a2.5 2.5 0 01.2-4.95 3.5 3.5 0 016.6.6 2.2 2.2 0 01.2 4.35z" />
    <path d="M3.25 11h9.5M3.25 13.75h6.5" />
  </svg>
)

/** A gear beside lines of log, for systemd Journal (never systemd's logo). */
export const SystemdJournalIcon = () => (
  <svg {...base}>
    <circle cx="5" cy="5.5" r="2" />
    <path d="M5 1.75v1.75M5 7.5v1.75M1.25 5.5H3M7 5.5h1.75" />
    <path d="M10 4.25h4.25M10 7h4.25M2.25 11h12M2.25 13.75h8" />
  </svg>
)

/** Messages queued up, one behind the other, on their way out, for IBM MQ (never IBM's logo). */
export const IbmMqIcon = () => (
  <svg {...base}>
    <path d="M1.75 4.25v7.5M4.25 4.25v7.5" />
    <rect x="6.75" y="4.25" width="7.5" height="7.5" rx="1" />
    <path d="M6.75 5.25l3.75 3 3.75-3" />
  </svg>
)

/** A hub with Messages going out to all around it, for Solace PubSub+ (never Solace's logo). */
export const SolaceIcon = () => (
  <svg {...base}>
    <circle cx="8" cy="8" r="2.25" />
    <path d="M8 5.75V3.5M8 12.5v-2.25M5.75 8H3.5M12.5 8h-2.25" />
    <circle cx="8" cy="2.25" r="1" />
    <circle cx="8" cy="13.75" r="1" />
    <circle cx="2.25" cy="8" r="1" />
    <circle cx="13.75" cy="8" r="1" />
  </svg>
)

/** Items lined up in a tray open at its end, for a Queue. */
export const QueueIcon = () => (
  <svg {...base}>
    <path d="M14.25 3.75H1.75v8.5h12.5" />
    <path d="M4.75 6.25v3.5M8 6.25v3.5M11.25 6.25v3.5" />
  </svg>
)

/** Waves from a point, for a Topic Subscription. */
export const TopicIcon = () => (
  <svg {...base}>
    <path d="M3.25 12.75h.01" />
    <path d="M3.25 8.25a4.5 4.5 0 0 1 4.5 4.5M3.25 3.75a9 9 0 0 1 9 9" />
  </svg>
)

/** An envelope, for one Message on a Queue. */
export const MessageIcon = () => (
  <svg {...base}>
    <path d="M1.75 3.75h12.5v8.5H1.75z" />
    <path d="M2 4.25l6 4.5 6-4.5" />
  </svg>
)

/** Lines of text, for a Log Stream. */
export const LogIcon = () => (
  <svg {...base}>
    <path d="M2.75 3.5h10.5M2.75 6.5h10.5M2.75 9.5h7M2.75 12.5h8.5" />
  </svg>
)

export const WarningIcon = () => (
  <svg {...base}>
    <path d="M8 2.25l6.25 11H1.75z" />
    <path d="M8 6.5v3M8 11.25h.01" />
  </svg>
)

/** Rows of names with their details alongside, for showing or hiding tree details. */
export const DetailsIcon = () => (
  <svg {...base}>
    <path d="M2 4h6M2 8h6M2 12h6M11 4h3M11 8h3M11 12h3" />
  </svg>
)

/** A page of lines with a narrow overview strip down its side, for showing or hiding the minimap. */
export const MinimapIcon = () => (
  <svg {...base}>
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d="M4.5 5.5h3.5M4.5 8h4M4.5 10.5h2.5M10.75 2.5v11" />
  </svg>
)

/** Two Panes turning from side by side to one above the other: a split square and a curved arrow. */
export const FlipLayoutIcon = () => (
  <svg {...base}>
    <rect x="2" y="2" width="8.5" height="8.5" rx="1.25" />
    <path d="M6.25 2v8.5M13.5 6.5v3.5a3.5 3.5 0 0 1-3.5 3.5H6.5M8.25 11.75l-1.75 1.75 1.75 1.75" />
  </svg>
)

export const PlusIcon = () => (
  <svg {...base}>
    <path d="M8 3v10M3 8h10" />
  </svg>
)

export const CloseIcon = () => (
  <svg {...base}>
    <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
  </svg>
)

export const TrashIcon = () => (
  <svg {...base}>
    <path d="M2.75 4.25h10.5M6.25 4.25v-1.5h3.5v1.5M4.25 4.25l.6 8.6c.03.4.36.65.75.65h4.8c.39 0 .72-.25.75-.65l.6-8.6" />
    <path d="M6.75 7v4M9.25 7v4" />
  </svg>
)

export const ReloadIcon = () => (
  <svg {...base}>
    <path d="M13 8a5 5 0 1 1-1.5-3.55" />
    <path d="M12.25 2v2.75H9.5" />
  </svg>
)

export const PencilIcon = () => (
  <svg {...base}>
    <path d="M10.75 2.5l2.75 2.75-7.5 7.5-3.5.75.75-3.5z" />
    <path d="M9.25 4l2.75 2.75" />
  </svg>
)

/** A key, for trusting a server's host key. */
export const KeyIcon = () => (
  <svg {...base}>
    <circle cx="5.25" cy="10.75" r="2.75" />
    <path d="M7.25 8.75l6-6M11.25 4.75l1.75 1.75M9.75 6.25l1.25 1.25" />
  </svg>
)

/** Two overlapping sheets, for making a copy. */
export const DuplicateIcon = () => (
  <svg {...base}>
    <rect x="5.25" y="5.25" width="8" height="8" rx="1" />
    <path d="M10.75 5.25V3.5c0-.4-.35-.75-.75-.75H3.5c-.4 0-.75.35-.75.75V10c0 .4.35.75.75.75h1.75" />
  </svg>
)

/** A chain link pulled apart, for disconnecting. */
export const UnlinkIcon = () => (
  <svg {...base}>
    <path d="M7 4.5l1.6-1.6a2.5 2.5 0 0 1 3.5 3.5L10.5 8" />
    <path d="M9 11.5l-1.6 1.6a2.5 2.5 0 0 1-3.5-3.5L5.5 8" />
    <path d="M2.25 5.5h1.5M5.5 2.25v1.5M13.75 10.5h-1.5M10.5 13.75v-1.5" />
  </svg>
)

/** Half dark, half light: switches between the themes. */
export const ThemeIcon = () => (
  <svg {...base}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M8 2.25a5.75 5.75 0 0 0 0 11.5z" fill="currentColor" />
  </svg>
)

export const GearIcon = () => (
  <svg {...base}>
    <circle cx="8" cy="8" r="2" />
    <path d="M6.9 1.75h2.2l.35 1.7 1.2.7 1.65-.55 1.1 1.9-1.3 1.15v1.4l1.3 1.15-1.1 1.9-1.65-.55-1.2.7-.35 1.7H6.9l-.35-1.7-1.2-.7-1.65.55-1.1-1.9 1.3-1.15v-1.4L2.6 5.5l1.1-1.9 1.65.55 1.2-.7z" />
  </svg>
)

/** The Polyscope mark: many small lenses inside one aperture. */
export const ApertureMark = () => (
  <svg className="aperture" width="148" height="148" viewBox="0 0 148 148" aria-hidden="true" focusable="false">
    <circle className="aperture-ring" cx="74" cy="74" r="70" />
    <circle className="aperture-ring aperture-ring--inner" cx="74" cy="74" r="62" />
    {[
      [74, 74],
      [74, 38],
      [105.2, 56],
      [105.2, 92],
      [74, 110],
      [42.8, 92],
      [42.8, 56]
    ].map(([cx, cy], i) => (
      <circle key={i} className={i === 0 ? 'aperture-lens aperture-lens--centre' : 'aperture-lens'} cx={cx} cy={cy} r="17" style={{ animationDelay: `${i * 70}ms` }} />
    ))}
  </svg>
)
