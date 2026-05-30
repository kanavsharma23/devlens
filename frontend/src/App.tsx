import { useState, useCallback } from 'react'
import './App.css'
import { RunButton } from './components/RunButton'
import { LiveQueryPanel } from './components/LiveQueryPanel'
import { BucketSection } from './components/BucketSection'
import type { SSEEvent, Feature, Bucket } from './types'

type Status = 'idle' | 'running' | 'done' | 'error'

const BUCKET_ORDER: Bucket[] = ['healthy', 'hidden_gem', 'zombie', 'silent_failure', 'unverified']

export default function App() {
  const [status, setStatus] = useState<Status>('idle')
  const [events, setEvents] = useState<SSEEvent[]>([])
  const [features, setFeatures] = useState<Feature[] | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const startAnalysis = useCallback(() => {
    setStatus('running')
    setEvents([])
    setFeatures(null)
    setErrorMsg(null)

    const es = new EventSource('/analyze')

    const handle = (type: SSEEvent['type']) => (e: MessageEvent) => {
      const data = JSON.parse(e.data)
      setEvents(prev => [...prev, { type, ...data } as SSEEvent])

      if (type === 'done') {
        setFeatures(data.classification)
        setStatus('done')
        es.close()
      } else if (type === 'error') {
        setErrorMsg(data.message)
        setStatus('error')
        es.close()
      }
    }

    const eventTypes: SSEEvent['type'][] = [
      'task_started', 'thinking', 'tool_call', 'tool_result', 'agent_message', 'done', 'error'
    ]
    eventTypes.forEach(t => es.addEventListener(t, handle(t)))

    es.onerror = () => {
      if (status !== 'done') {
        setErrorMsg('Connection lost. Is the backend running on port 3000?')
        setStatus('error')
      }
      es.close()
    }
  }, [status])

  const grouped = features
    ? BUCKET_ORDER.reduce<Record<Bucket, Feature[]>>((acc, b) => {
        acc[b] = features.filter(f => f.bucket === b)
        return acc
      }, {} as Record<Bucket, Feature[]>)
    : null

  return (
    <div className="min-h-screen bg-[#0f1117] text-slate-200">
      {/* Header */}
      <header className="border-b border-slate-800 px-6 py-4 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-white tracking-tight">DevLens</h1>
          <p className="text-xs text-slate-500 mt-0.5">Feature health analysis via Linear · PostHog · Sentry</p>
        </div>
        <RunButton status={status} onClick={startAnalysis} />
      </header>

      <main className="max-w-7xl mx-auto px-6 py-6 space-y-6">
        {/* Error banner */}
        {status === 'error' && errorMsg && (
          <div className="rounded-lg border border-red-800 bg-red-950/40 px-4 py-3 text-red-300 text-sm">
            <span className="font-medium">Error:</span> {errorMsg}
          </div>
        )}

        {/* Idle state */}
        {status === 'idle' && (
          <div className="flex flex-col items-center justify-center py-24 text-center">
            <div className="w-16 h-16 rounded-2xl bg-slate-800 flex items-center justify-center mb-4">
              <svg className="w-8 h-8 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5}
                  d="M9 17.25v1.007a3 3 0 01-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0115 18.257V17.25m6-12V15a2.25 2.25 0 01-2.25 2.25H5.25A2.25 2.25 0 013 15V5.25m18 0A2.25 2.25 0 0018.75 3H5.25A2.25 2.25 0 003 5.25m18 0H3" />
              </svg>
            </div>
            <h2 className="text-slate-300 font-medium mb-1">No analysis yet</h2>
            <p className="text-slate-500 text-sm max-w-sm">
              Click <strong className="text-slate-300">Run Analysis</strong> to scan your features across Linear, PostHog, and Sentry.
            </p>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Live Query Panel */}
          {(status === 'running' || status === 'done' || status === 'error') && events.length > 0 && (
            <div className="lg:col-span-1">
              <LiveQueryPanel events={events} isRunning={status === 'running'} />
            </div>
          )}

          {/* Results */}
          {grouped && features && features.length > 0 && (
            <div className="lg:col-span-1 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-medium text-slate-400 uppercase tracking-wider">
                  Classification Results
                </h2>
                <span className="text-xs text-slate-500">{features.length} features</span>
              </div>
              {BUCKET_ORDER.map(bucket =>
                grouped[bucket].length > 0 ? (
                  <BucketSection key={bucket} bucket={bucket} features={grouped[bucket]} />
                ) : null
              )}
            </div>
          )}

          {/* Done but no features */}
          {status === 'done' && (!features || features.length === 0) && (
            <div className="lg:col-span-1 rounded-lg border border-slate-700 bg-slate-800/40 px-4 py-6 text-center text-slate-400 text-sm">
              Analysis complete but no features were classified.
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
