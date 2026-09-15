export function FolioMark({ size = 20 }: { size?: number }) {
  return (
    <svg aria-hidden="true" height={size} viewBox="0 0 32 32" width={size} xmlns="http://www.w3.org/2000/svg">
      <rect fill="#15241f" height="32" rx="7" width="32" />
      <path
        d="M6.5 8.5h8.5l2 2v13H6.5zM17 10.5h8.5v13H17zM9 14h5M9 17h5M19.5 14h3.5M19.5 17h3.5"
        fill="none"
        stroke="#f1f5ec"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
      />
    </svg>
  )
}
