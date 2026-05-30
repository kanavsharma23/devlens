import type { Feature } from '../types'

interface Props {
  feature: Feature
}

export function FeatureCard({ feature }: Props) {
  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800/50 p-4 space-y-2 hover:border-slate-600 transition-colors">
      <div className="flex items-start justify-between gap-2">
        <div>
          <span className="text-xs text-slate-500 font-mono">{feature.identifier}</span>
          <h3 className="text-sm font-medium text-slate-200 mt-0.5">{feature.name}</h3>
        </div>
        {feature.bucket_source === 'rule_engine' && (
          <span className="shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-green-900/50 text-green-400 border border-green-800">
            ✓ Verified
          </span>
        )}
      </div>

      {feature.metrics && (
        <div className="flex gap-3 text-xs">
          <MetricBadge label="events" value={feature.metrics.usage_events} />
          <MetricBadge label="users" value={feature.metrics.unique_users} />
          <MetricBadge label="errors" value={feature.metrics.error_count} />
        </div>
      )}

      {feature.key_metric && (
        <p className="text-xs text-slate-400">
          <span className="text-slate-500">key: </span>{feature.key_metric}
        </p>
      )}

      <p className="text-xs text-slate-400 leading-relaxed">{feature.reasoning}</p>

      {feature._warning && (
        <p className="text-xs text-yellow-500/80 bg-yellow-900/20 rounded px-2 py-1">
          ⚠ {feature._warning}
        </p>
      )}
    </div>
  )
}

function MetricBadge({ label, value }: { label: string; value: number | string | undefined }) {
  return (
    <span className="bg-slate-700/60 rounded px-1.5 py-0.5 text-slate-300">
      <span className="text-slate-500">{label}: </span>
      {value ?? '—'}
    </span>
  )
}
