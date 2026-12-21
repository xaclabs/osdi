export function OsdiMark({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" fill="none" className={className} aria-hidden="true">
      <rect
        x="2"
        y="2"
        width="36"
        height="36"
        rx="4"
        fill="var(--osdi-surface)"
        stroke="var(--osdi-line)"
        strokeWidth="2.5"
      />
      <rect
        x="9"
        y="9"
        width="10"
        height="10"
        fill="var(--osdi-violet)"
        stroke="var(--osdi-line)"
        strokeWidth="1.5"
      />
      <rect
        x="21"
        y="9"
        width="10"
        height="10"
        fill="var(--osdi-coral)"
        stroke="var(--osdi-line)"
        strokeWidth="1.5"
      />
      <rect
        x="9"
        y="21"
        width="10"
        height="10"
        fill="var(--osdi-signal)"
        stroke="var(--osdi-line)"
        strokeWidth="1.5"
      />
      <rect
        x="21"
        y="21"
        width="10"
        height="10"
        fill="var(--osdi-ink)"
        stroke="var(--osdi-line)"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function GitHubMark({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

export function SlackMark({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path
        fill="#36C5F0"
        d="M5.04 15.12a2.02 2.02 0 1 1-2.02-2.02h2.02v2.02zm1.02 0a2.02 2.02 0 0 1 4.04 0v5.06a2.02 2.02 0 1 1-4.04 0v-5.06z"
      />
      <path
        fill="#2EB67D"
        d="M8.08 7.04a2.02 2.02 0 1 1 2.02-2.02v2.02H8.08zm0 1.02a2.02 2.02 0 0 1 0 4.04H3.02a2.02 2.02 0 1 1 0-4.04h5.06z"
      />
      <path
        fill="#ECB22E"
        d="M18.96 10.1a2.02 2.02 0 1 1 2.02 2.02h-2.02V10.1zm-1.02 0a2.02 2.02 0 0 1-4.04 0V5.04a2.02 2.02 0 1 1 4.04 0v5.06z"
      />
      <path
        fill="#E01E5A"
        d="M15.92 18.96a2.02 2.02 0 1 1-2.02 2.02v-2.02h2.02zm0-1.02a2.02 2.02 0 0 1 0-4.04h5.06a2.02 2.02 0 1 1 0 4.04h-5.06z"
      />
    </svg>
  );
}
