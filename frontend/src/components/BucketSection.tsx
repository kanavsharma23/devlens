import { useState } from 'react'
import { FeatureCard } from './FeatureCard'
import type { Bucket, Feature } from '../types'

interface Props {
  bucket: Bucket
  features: Feature[]
}

const BUCKET_META: Record<Bucket, { label: string; color: string; dot: string; bg: string }> = {
  healthy:        { label: 'Healthy',        color: 'text-green-400',  dot: 'bg-green-400',  bg: 'border-green-800/60 bg-green-900/10' },
  zombie:         { label: 'Zombie',         color: 'text-yellow-400', dot: 'bg-yellow-400', bg: 'border-yellow-800/60 bg-yellow-900/10' },
  silent_failure: { label: 'Silent Failure', color: 'text-red-400',    dot: 'bg-red-400',    bg: 'border-red-800/60 bg-red-900/10' },
  hidden_gem:     { label: 'Hidden Gem',     color: 'text-purple-400', dot: 'bg-purple-400', bg: 'border-purple-800/60 bg-purple-900/10' },
  unverified:     { label: 'Unverified',     color: 'text-slate-400',  dot: 'bg-slate-400',  bg: 'border-slate-700 bg-slate-800/20' },
}

export function BucketSection({ bucket, features }: Props) {
  const [open, setOpen] = useState(true)
  const meta = BUCKET_META[bucket]

  return (
    <div className={`rounded-xl border ${meta.bg} overflow-hidden`}>
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center justify-between px-4 py-3 hover:bg-white/5 transition-colors"
      >
        <div className="flex items-center gap-2">
          <span className={`w-2 h-2 rounded-full ${meta.dot}`} />
          <span className={`text-sm font-medium ${meta.color}`}>{meta.label}</span>
          <span className="text-xs text-slate-500 ml-1">{features.length}</span>
        </div>
        <svg
          className={`w-4 h-4 text-slate-500 transition-transform ${open ? 'rotate-180' : ''}`}
          fill="none" viewBox="0 0 24 24" stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {open && (
        <div className="px-3 pb-3 space-y-2">
          {features.map(f => (
            <FeatureCard key={f.identifier} feature={f} />
          ))}
        </div>
      )}
    </div>
  )
}
