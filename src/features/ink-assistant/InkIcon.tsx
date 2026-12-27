import type { LucideProps } from 'lucide-react'

export function InkIcon({ size = 18, strokeWidth, ...props }: LucideProps) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24"
    fill="none" stroke="currentColor" strokeWidth={strokeWidth ?? (Number(size) <= 16 ? 1.95 : 1.85)}
    strokeLinecap="round" strokeLinejoin="round" {...props}>
    <path d="M8.5 3.2C10.1 1.6 13 1.75 13 4c0 2.85-10.2 3.1-10.2 9.8 0 4.65 3.9 7.5 8.8 7.5 5.65 0 9.55-3.2 9.9-8.3-1.65 2.85-4.15 4.4-7.5 4.6M13 4.8c1.15 1.8 4.65 2.35 6 5.15 M7 13.4q1.3-2.2 2.65 0m3.1 0q1.35-2.2 2.65 0"/>
  </svg>
}
