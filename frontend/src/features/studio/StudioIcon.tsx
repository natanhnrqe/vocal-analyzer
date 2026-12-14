const shapes = {
  wave: <path d="M2 12h3l2.7-6 3.6 12 3.5-13 2.8 7H22" />,
  play: <path d="m9 5 11 7-11 7z" fill="currentColor" strokeLinejoin="round" />,
  pause: <path d="M9 5v14m6-14v14" strokeWidth="3.3" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />,
  mic: (
    <>
      <rect x="9" y="2.5" width="6" height="13" rx="3" />
      <path d="M5.5 11v1a6.5 6.5 0 0 0 13 0v-1M12 18.5v3M9 21.5h6" />
    </>
  ),
  volume: (
    <>
      <path d="M3 9v6h4l5 4V5L7 9H3Z" />
      <path d="M15.5 9a4.5 4.5 0 0 1 0 6M18.5 6a8.5 8.5 0 0 1 0 12" />
    </>
  ),
  follow: (
    <>
      <rect x="3" y="5.5" width="18" height="13" rx="2" />
      <path d="M12 3v18m-3-13 3 3 3-3" />
    </>
  ),
  timeline: (
    <>
      <rect x="3" y="5.5" width="18" height="13" rx="2" />
      <path d="M6 12h2l2-3 3 6 2-3h3" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  reset: (
    <>
      <path d="M5 9a7.5 7.5 0 1 1 .8 7.5M5 4v5h5" />
    </>
  ),
  chevron: <path d="m6 9 6 6 6-6" />,
  controls: (
    <>
      <path d="M5 3v6m0 4v8m7-18v11m0 4v3m7-18v3m0 4v11M3 9h4m3 5h4m3-8h4" />
    </>
  ),
  up: <path d="m7 14 5-5 5 5" />,
  down: <path d="m7 10 5 5 5-5" />,
  trash: (
    <>
      <path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3" />
    </>
  ),
}

export function StudioIcon({ name, size = 18 }: { name: keyof typeof shapes; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shapes[name]}
    </svg>
  )
}
