interface Props {
  status: 'idle' | 'running' | 'done' | 'error'
  onClick: () => void
}

export function RunButton({ status, onClick }: Props) {
  const isRunning = status === 'running'

  return (
    <button
      onClick={onClick}
      disabled={isRunning}
      className={[
        'flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-all',
        isRunning
          ? 'bg-slate-700 text-slate-400 cursor-not-allowed'
          : 'bg-violet-600 hover:bg-violet-500 text-white shadow-lg shadow-violet-900/30',
      ].join(' ')}
    >
      {isRunning ? (
        <>
          <span className="w-3 h-3 rounded-full border-2 border-slate-500 border-t-violet-400 animate-spin" />
          Running…
        </>
      ) : (
        <>
          <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20">
            <path d="M6.3 2.841A1.5 1.5 0 004 4.11V15.89a1.5 1.5 0 002.3 1.269l9.344-5.89a1.5 1.5 0 000-2.538L6.3 2.84z" />
          </svg>
          Run Analysis
        </>
      )}
    </button>
  )
}
