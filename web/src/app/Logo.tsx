export const Logo = ({ size = 24 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
    <rect width="24" height="24" rx="6" fill="var(--ink)" />
    <path d="M7 5.5h6.5a4 4 0 0 1 0 8H10v5H7z" fill="var(--surface)" />
    <path d="M10 8.3v2.4h3.3a1.2 1.2 0 0 0 0-2.4z" fill="#4f78f5" />
  </svg>
)

/** The uploaded logo, or Pageflow's. Decorative: pair it with the workspace's name. */
export const WorkspaceLogo = ({ src, size = 24 }: { src: string | null | undefined; size?: number }) =>
  src ? <img src={src} alt="" style={{ flex: 'none', height: size, maxWidth: size * 4, objectFit: 'contain' }} /> : <Logo size={size} />
