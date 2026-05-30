import { useEffect, useRef } from 'react'
import { Light as SyntaxHighlighter } from 'react-syntax-highlighter'
import sql from 'react-syntax-highlighter/dist/esm/languages/hljs/sql'
import { atomOneDark } from 'react-syntax-highlighter/dist/esm/styles/hljs'
import type { SSEEvent } from '../types'

SyntaxHighlighter.registerLanguage('sql', sql)

interface Props {
  events: SSEEvent[]
  isRunning: boolean
}

export function LiveQueryPanel({ events, isRunning }: Props) {
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [events])

  return (
    <div className="rounded-xl border border-slate-700 bg-slate-900 flex flex-col overflow-hidden h-[600px]">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-700 bg-slate-800/60">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-slate-300 uppercase tracking-wider">Live Query Log</span>
          {isRunning && (
            <span className="flex items-center gap-1 text-xs text-violet-400">
              <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-pulse" />
              streaming
            </span>
          )}
        </div>
        <span className="text-xs text-slate-500">{events.length} events</span>
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-1.5 font-mono text-xs">
        {events.map((ev, i) => (
          <EventRow key={i} event={ev} />
        ))}
        <div ref={bottomRef} />
      </div>
    </div>
  )
}

function EventRow({ event }: { event: SSEEvent }) {
  switch (event.type) {
    case 'task_started':
      return (
        <div className="text-slate-400">
          <span className="text-violet-400 mr-2">▶ task</span>
          <span className="text-slate-300">{event.task.slice(0, 120)}{event.task.length > 120 ? '…' : ''}</span>
        </div>
      )

    case 'thinking':
      return (
        <div className="text-slate-500">
          <span className="text-yellow-500/70 mr-2">◌ think</span>
          step {event.step}
        </div>
      )

    case 'tool_call':
      return (
        <div className="space-y-1">
          <div>
            <span className="text-blue-400 mr-2">→ {event.name}</span>
            <span className="text-slate-500">step {event.step}</span>
          </div>
          {event.sql && (
            <div className="rounded-md overflow-hidden border border-slate-700 ml-4">
              <div className="px-2 py-0.5 bg-slate-800 text-slate-500 text-[10px] uppercase tracking-wider">SQL</div>
              <SyntaxHighlighter
                language="sql"
                style={atomOneDark}
                customStyle={{ margin: 0, padding: '8px 12px', background: '#1a1d27', fontSize: '11px', lineHeight: '1.6' }}
                wrapLines
                wrapLongLines
              >
                {event.sql}
              </SyntaxHighlighter>
            </div>
          )}
          {!event.sql && (
            <div className="ml-4 text-slate-500">
              {Object.entries(event.args)
                .filter(([k]) => k !== 'sql')
                .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
                .join(' ')}
            </div>
          )}
        </div>
      )

    case 'tool_result':
      return (
        <div>
          <span className={event.success ? 'text-green-400 mr-2' : 'text-red-400 mr-2'}>
            {event.success ? '✓' : '✗'} {event.name}
          </span>
          <span className="text-slate-400">{event.summary}</span>
        </div>
      )

    case 'agent_message':
      return (
        <div className="text-slate-300 bg-slate-800/50 rounded px-2 py-1 border border-slate-700">
          <span className="text-violet-400 mr-2">💬</span>
          {event.content}
        </div>
      )

    case 'done':
      return (
        <div className="text-slate-400 border-t border-slate-700 pt-1.5 mt-1">
          <span className="text-green-400 mr-2">✓ done</span>
          {event.classification
            ? `${event.classification.length} features classified`
            : 'no classification returned'}
          {event.hit_limit && <span className="text-yellow-500 ml-2">(tool limit reached)</span>}
        </div>
      )

    case 'error':
      return (
        <div className="text-red-400">
          <span className="mr-2">✗ error</span>{event.message}
        </div>
      )

    default:
      return null
  }
}
