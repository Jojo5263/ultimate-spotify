import type { SVGProps } from 'react'

type IconProps = SVGProps<SVGSVGElement>

const base: IconProps = {
  width: 24,
  height: 24,
  'aria-hidden': true,
  focusable: false
}

export function SpotifyMark({ size = 32 }: { size?: number }): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden focusable="false">
      <circle cx="16" cy="16" r="16" fill="#1ed760" />
      <path d="M8 11.4c5.3-1.5 11-1 15.9 1.6" fill="none" stroke="#000" strokeWidth="2.5" strokeLinecap="round" />
      <path d="M9.2 16.3c4.3-1.1 8.9-.7 12.7 1.4" fill="none" stroke="#000" strokeWidth="2.1" strokeLinecap="round" />
      <path d="M10.3 20.8c3.3-.8 6.8-.5 9.6 1.1" fill="none" stroke="#000" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

export function IconHome(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <path d="M13.4 3.3a2.1 2.1 0 0 0-2.8 0L3.3 9.9A1.5 1.5 0 0 0 3 11v8.5A1.5 1.5 0 0 0 4.5 21h4.7a1 1 0 0 0 1-1v-4.4h3.6V20a1 1 0 0 0 1 1h4.7a1.5 1.5 0 0 0 1.5-1.5V11a1.5 1.5 0 0 0-.3-1.1l-7.3-6.6Z" />
    </svg>
  )
}

export function IconSearch(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" {...props}>
      <circle cx="10.5" cy="10.5" r="6.7" />
      <path d="m15.6 15.6 5 5" />
    </svg>
  )
}

export function IconLibrary(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <rect x="3" y="4" width="2.8" height="16" rx="1" />
      <rect x="8.2" y="4" width="2.8" height="16" rx="1" />
      <path d="M14.1 5.1a1 1 0 0 1 1.2-.7l2.7.7a1 1 0 0 1 .7 1.2l-3.1 12.6a1 1 0 0 1-1.2.7l-2.7-.7a1 1 0 0 1-.7-1.2L14.1 5.1Z" />
    </svg>
  )
}

export function IconPlus(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" {...props}>
      <rect x="3.6" y="3.6" width="16.8" height="16.8" rx="3.2" />
      <path d="M12 8v8M8 12h8" />
    </svg>
  )
}

export function IconMusic(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <path d="M20 4.2a1 1 0 0 0-1.2-.8l-8 1.7A1.5 1.5 0 0 0 9.6 6.6v9.1a3.7 3.7 0 1 0 2 3.3V8.3l6.4-1.4v6a3.7 3.7 0 1 0 2 3.3V4.2Z" />
    </svg>
  )
}

export function IconQueue(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" {...props}>
      <path d="M3.5 6.5h13M3.5 11.5h13M3.5 16.5h8" />
      <path d="M17 13.5v7l4.5-3.5-4.5-3.5Z" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function IconDevices(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="2.5" y="4.5" width="13" height="9" rx="1.8" />
      <path d="M6.5 17.5h5" />
      <rect x="16.5" y="9.5" width="5" height="10" rx="1.4" />
    </svg>
  )
}

export function IconVolume(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <path d="M4 9.2h3l4.3-3.7a.7.7 0 0 1 1.2.5v11.9a.7.7 0 0 1-1.2.5L7 14.8H4a1 1 0 0 1-1-1v-3.6a1 1 0 0 1 1-1Z" />
      <path d="M15.2 8.6a.9.9 0 0 1 1.3 0 5.7 5.7 0 0 1 0 6.8.9.9 0 0 1-1.3-1.2 4 4 0 0 0 0-4.4.9.9 0 0 1 0-1.2Z" />
      <path d="M17.8 6a.9.9 0 0 1 1.3 0 9.3 9.3 0 0 1 0 12 .9.9 0 0 1-1.3-1.2 7.5 7.5 0 0 0 0-9.6.9.9 0 0 1 0-1.2Z" />
    </svg>
  )
}

export function IconHeart(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" {...props}>
      <path d="M12 20.2 4.5 13a4.9 4.9 0 0 1 0-7 5 5 0 0 1 7.5 0 5 5 0 0 1 7.5 0 4.9 4.9 0 0 1 0 7L12 20.2Z" strokeLinejoin="round" />
    </svg>
  )
}

export function IconShuffle(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M3 7h3.2c2 0 3.4 1 4.5 2.7l2.6 4.6c1.1 1.7 2.5 2.7 4.5 2.7H21" />
      <path d="m18 14 3 3-3 3" />
      <path d="M3 17h3.2c1.3 0 2.3-.4 3.2-1.2" />
      <path d="M13.4 8.2c.9-.8 1.9-1.2 3.2-1.2H21" />
      <path d="m18 4 3 3-3 3" />
    </svg>
  )
}

export function IconRepeat(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M17 3.5 20.5 7 17 10.5" />
      <path d="M20.5 7H7a3.5 3.5 0 0 0-3.5 3.5v1" />
      <path d="M7 20.5 3.5 17 7 13.5" />
      <path d="M3.5 17H17a3.5 3.5 0 0 0 3.5-3.5v-1" />
    </svg>
  )
}

export function IconPrev(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <rect x="4.5" y="5" width="2.4" height="14" rx="1" />
      <path d="M19.5 6.2v11.6a.8.8 0 0 1-1.3.6L9.4 12.6a.75.75 0 0 1 0-1.2l8.8-5.8a.8.8 0 0 1 1.3.6Z" />
    </svg>
  )
}

export function IconNext(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <rect x="17.1" y="5" width="2.4" height="14" rx="1" />
      <path d="M4.5 6.2v11.6a.8.8 0 0 0 1.3.6l8.8-5.8a.75.75 0 0 0 0-1.2L5.8 5.6a.8.8 0 0 0-1.3.6Z" />
    </svg>
  )
}

export function IconPlay(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <path d="M8 5.4v13.2a.8.8 0 0 0 1.2.7l10.4-6.6a.8.8 0 0 0 0-1.4L9.2 4.7A.8.8 0 0 0 8 5.4Z" />
    </svg>
  )
}

export function IconPause(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="currentColor" {...props}>
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  )
}

export function IconChevronLeft(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="m14.5 6-6 6 6 6" />
    </svg>
  )
}

export function IconChevronRight(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="m9.5 6 6 6-6 6" />
    </svg>
  )
}

export function IconSliders(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" {...props}>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9M4 12h16" />
      <circle cx="15" cy="7" r="2.2" />
      <circle cx="9" cy="17" r="2.2" />
    </svg>
  )
}

export function IconClose(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" {...props}>
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  )
}

export function IconHelp(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
      <path d="M12 17h.01" />
    </svg>
  )
}

export function IconMic(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 10a7 7 0 0 0 14 0" />
      <path d="M12 17v4M8 21h8" />
    </svg>
  )
}

export function IconRefresh(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M21 2v6h-6" />
      <path d="M3 12a9 9 0 0 1 15-6.7L21 8" />
      <path d="M3 22v-6h6" />
      <path d="M21 12a9 9 0 0 1-15 6.7L3 16" />
    </svg>
  )
}

export function IconVisuals(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M2 12h3l3-9 4 18 3-9h3" />
    </svg>
  )
}

export function IconWarning(props: IconProps): React.JSX.Element {
  return (
    <svg {...base} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...props}>
      <path d="M12 3.5 2.8 19.5h18.4L12 3.5Z" />
      <path d="M12 9.5v4.5M12 17.2v.1" />
    </svg>
  )
}
