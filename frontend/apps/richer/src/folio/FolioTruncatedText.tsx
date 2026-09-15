export function FolioTruncatedText({ children, className = '' }: { children: string; className?: string }) {
  return (
    <span className={`folio-truncate ${className}`.trim()} title={children}>
      {children}
    </span>
  )
}
