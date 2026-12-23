import React, { useEffect, useRef, useState } from 'react'
import { Loader2, Plus, Sparkles } from 'lucide-react'
import { runConditionsAPI, type RuleModel } from '@/utils/api'
import { formatCost } from '@/components/ai-modal/format'
import { useRuleCheck } from './useRuleCheck'
import { RuleSample } from './RuleSample'

interface Props {
  sheetId: string
  // The rule as text ('' = every row runs).
  value: string
  onChange: (rule: string) => void
  // The drawer or dialog is open: read the model and check the rule only then.
  active: boolean
  // What a row that fails the rule does here ("is skipped" for a run, "waits" for auto-run).
  skippedNote?: string
  // Inside a section already titled "Only run if" (the AI and HTTP drawers).
  untitled?: boolean
}

const SOURCE: Record<string, string> = {
  picked: 'the model you picked', sheet: "this sheet's default model", account: 'your default model',
}

// "Only run if" for AI, HTTP API and enrichment columns and auto-run: say in
// plain words which rows should run and "Write the rule" turns it into a rule
// with one small call to the default model, or write the rule yourself. Cubex
// then checks every row against the rule without AI.
export const RunIfField: React.FC<Props> = ({ sheetId, value, onChange, active, skippedNote, untitled }) => {
  const title = untitled ? null : <p className="text-sm font-medium text-gray-700">Only run if</p>
  const [open, setOpen] = useState(value.trim() !== '')
  const [words, setWords] = useState('')
  const [model, setModel] = useState<RuleModel | null>(null)
  const [writing, setWriting] = useState(false)
  // kept: the AI's rule is in the note only (the person's stays in the box), so typing on doesn't take it away.
  const [written, setWritten] = useState<{ text: string; kept?: boolean } | null>(null)
  const [writeError, setWriteError] = useState<string | null>(null)
  const check = useRuleCheck(sheetId, value, active && open)
  // An answer can take minutes. One asked for before Remove, a close or another sheet is dropped (asked moves on), and
  // one that finds the rule changed by hand is shown, never put in its place. It goes in through the newest onChange:
  // the one from the click may hold the form as it was. A box that is only out of sight (its section folded, the
  // review step) still takes its rule: without it the run would take every row.
  const asked = useRef(0)
  const now = useRef({ value, onChange })
  now.current = { value, onChange }
  const forget = () => { asked.current++; setWriting(false) }
  useEffect(() => { forget() }, [sheetId, active])

  useEffect(() => { if (value.trim()) setOpen(true) }, [value])
  useEffect(() => {
    if (!active || !open) return
    let alive = true
    runConditionsAPI.model(sheetId).then(m => { if (alive) setModel(m) }).catch(() => {})
    return () => { alive = false }
  }, [sheetId, active, open])

  const write = async () => {
    setWriting(true); setWriteError(null); setWritten(null)
    const [mine, before] = [++asked.current, value]
    try {
      const out = await runConditionsAPI.generate(sheetId, words)
      if (mine !== asked.current) return
      const by = `Written by ${out.model}${out.cost_usd !== null ? ` for ${formatCost(out.cost_usd)}` : ''}`
      if (now.current.value !== before) {
        const text = `${by}, but you changed the rule meanwhile, so yours stays. The AI's: ${out.check.rule}`
        setWritten({ text, kept: true })
        return
      }
      now.current.onChange(out.check.rule)
      setWritten({ text: `${by}. Check it, and edit it if it isn't right.` })
    } catch (e: any) {
      if (mine !== asked.current) return
      setWriteError(e?.response?.data?.error ?? "Couldn't write the rule. Try again, or write it yourself below.")
    } finally {
      if (mine === asked.current) setWriting(false)
    }
  }

  if (!open) {
    return (
      <div className="space-y-1" data-testid="run-if">
        {title}
        <button type="button" onClick={() => setOpen(true)}
          className="inline-flex items-center gap-1 text-xs text-gray-700 hover:text-cube-black">
          <Plus className="h-3.5 w-3.5" />Add a rule
        </button>
        <p className="text-xs text-gray-500">Every row runs.</p>
      </div>
    )
  }

  return (
    <div className="space-y-2" data-testid="run-if">
      <div className="flex items-center justify-between">
        {title ?? <span />}
        <button type="button" className="text-xs text-gray-500 hover:text-cube-black"
          onClick={() => {
            forget(); onChange(''); setWords(''); setWritten(null); setWriteError(null); setOpen(false)
          }}>
          Remove
        </button>
      </div>
      <textarea className="input w-full text-sm" rows={2} value={words} onChange={e => setWords(e.target.value)}
        aria-label="Which rows should run" maxLength={1000}
        placeholder="Which rows should run? For example: industry is SaaS or Fintech, and more than 50 employees" />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn-secondary inline-flex items-center gap-1 text-xs"
          disabled={writing || !words.trim() || !model?.model} onClick={write}>
          {writing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
          Write the rule
        </button>
        <span className="text-xs text-gray-500" data-testid="run-if-model">
          {model === null ? '' : model.model
            ? `Uses ${model.model} (${SOURCE[model.source ?? 'account']}). Often less than a cent, more on a model `
              + 'that thinks first.'
            : 'No default AI model yet: pick one in Settings → AI, or write the rule yourself below.'}
        </span>
      </div>
      {writeError && <p className="text-xs text-red-600">{writeError}</p>}

      <label className="block space-y-1">
        <span className="text-xs font-medium text-gray-700">Rule</span>
        <textarea className="input w-full font-mono text-xs" rows={2} value={value} spellCheck={false}
          onChange={e => { onChange(e.target.value); setWritten(w => (w?.kept ? w : null)) }} aria-label="Rule"
          placeholder={'{{Industry}} is "SaaS" AND {{Employees}} > 50'} />
      </label>
      {written && <p className="text-xs text-gray-500 break-words">{written.text}</p>}
      {check.state === 'checking' && <p className="text-xs text-gray-500">Checking the rule…</p>}
      {check.state === 'error' && <p className="text-xs text-red-600" data-testid="run-if-error">{check.error}</p>}
      {check.state === 'ok' && <RuleSample check={check.check} />}
      <p className="text-xs text-gray-500">
        {skippedNote ?? 'Rows that don\'t pass are skipped, cost nothing, and show "⏭️ Condition not met".'}
        {' '}Use is, is not, contains, is empty, &gt;, &lt;, is before, is after, is on, with AND, OR, NOT and
        brackets.
      </p>
    </div>
  )
}
