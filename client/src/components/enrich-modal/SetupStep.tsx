import React, { useEffect, useState } from 'react'
import { AccordionSection } from '../AccordionSection'
import { TregNotice } from '../TregNotice'
import { LoadingSpinner } from '../LoadingSpinner'
import { formatCost } from '@/components/ai-modal/format'
import type { OnStarted, EnrichDraft } from './draft'
import { cardMeta } from './copy'
import { InputsPane, inputsSummary } from './InputsPane'
import { ProvidersPane, providersSummary } from './ProvidersPane'
import { EmailChecksPane, acceptSummary } from './EmailChecksPane'
import { OutputsPane, outputsSummary } from './OutputsPane'
import { RowsLimitsPane } from './RowsLimitsPane'
import { ListSetupSection } from './ListSetupSection'
import { EstimateBox } from './EstimateBox'
import { RunButtons, quotedLimit } from './RunButtons'
import { continuing, providersPatch } from './run-request'
import { useSetupModel } from './useSetupModel'

interface Props {
  sheetId: string
  draft: EnrichDraft
  update: (patch: Partial<EnrichDraft>) => void
  columns: string[]
  selectedCount: number
  selectedRows: number[]
  rowGeneration?: number
  hasKey: boolean | undefined
  active: boolean
  filledColumns: Set<string> | null
  onChangeTool: () => void
  onCancel: () => void
  onStarted: OnStarted
  // An edit's Save landed: the drawer saves auto-run, says so and closes.
  onSaved?: (statusColumn: string) => void
  // Why no new run can start yet: a run on this column is still going (or loading).
  runBlock?: string | null
}

// Step 2: inputs mapped to columns, the waterfall's providers, outputs as new
// columns, rows and limits, the estimate, and the run buttons.
export const SetupStep: React.FC<Props> = (p) => {
  const { draft, update } = p
  const m = useSetupModel(p)
  // The start's own word on a new sheet's name (taken meanwhile), until the name changes.
  const [destError, setDestError] = useState<string | null>(null)
  const destKey = draft.list ? JSON.stringify(draft.list.dest) : ''
  useEffect(() => setDestError(null), [destKey])
  const card = m.card
  if (!card) return null
  const est = m.estimate.estimate
  // A tool with no listed price, or one the provider bills, has no cap worth showing.
  const billed = m.unpriced || m.ownKeySingle
  const cap = billed ? null : draft.maxCostPerRowUsd ?? est?.defaultMaxCostPerRowUsd ?? null
  const more = continuing(draft)
  const rowsSummary = `${m.rows === null ? '…' : m.rows.toLocaleString()} rows`
    + (cap !== null ? ` · up to ${formatCost(cap)}/row` : '')
  const problem = m.data.toolError || m.listSheetsError ? 'Try again above.'
    : !m.ready || !m.tool ? 'Loading the enrichment…'
    : p.runBlock ?? m.problem ?? (p.hasKey === false ? 'Add your treg key in Settings first.' : null)

  return (
    <div className="p-4 space-y-3">
      <TregNotice hasKey={p.hasKey} />
      <div className="flex items-start justify-between gap-3 border border-gray-200 p-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-gray-900">{card.title}</p>
          <p className="text-xs text-gray-500">{cardMeta(card).join(' · ')}</p>
        </div>
        <button type="button" onClick={p.onChangeTool} className="text-xs text-gray-700 underline hover:no-underline">
          Change
        </button>
      </div>

      {m.data.toolError || m.listSheetsError ? (
        <div className="border border-gray-200 p-3 text-sm text-gray-700 space-y-2">
          <p>{m.data.toolError ?? "Couldn't read this table's sheets."}</p>
          <button type="button" onClick={m.data.toolError ? m.data.retryTool : m.data.retrySetup}
            className="btn-secondary">Try again</button>
        </div>
      ) : !m.ready || !m.tool ? (
        <LoadingSpinner size="sm" message="Loading the enrichment…" className="py-8" />
      ) : (
        <>
          <div>
            <label htmlFor="enrich-column-name" className="block text-sm font-medium text-gray-700 mb-1">
              Column name
            </label>
            <input id="enrich-column-name" className={`input w-full ${m.statusNameProblem ? '!border-red-300' : ''}`}
              value={draft.columnName} onChange={e => update({ columnName: e.target.value })} />
            {m.statusNameProblem
              ? <p className="text-xs text-red-600 mt-1">{m.statusNameProblem}</p>
              : <p className="text-xs text-gray-500 mt-1">
                {more
                  ? 'Runs add to this column. Rename it to make a new column instead.'
                  : draft.list ? 'Shows how many rows each row added, or why it added none.'
                    : "Shows each row's result: found, not found, or why it failed."}
              </p>}
          </div>

          <AccordionSection title="Inputs" summary={inputsSummary(draft.bindings)} defaultOpen>
            <InputsPane tool={m.tool} bindings={draft.bindings} columns={p.columns} addsRows={!!draft.list}
              setBinding={(name, b) => {
                const next = { ...draft.bindings }
                if (b) next[name] = b; else delete next[name]
                update({ bindings: next })
              }}
              cleanDomains={draft.cleanDomains} setCleanDomains={v => update({ cleanDomains: v })} />
          </AccordionSection>

          {m.providers && (
            <AccordionSection title="Providers" summary={providersSummary(m.providers.rows, m.providers.stateOf)}>
              <ProvidersPane tool={m.tool} access={m.data.access} order={draft.providerOrder} skip={draft.skipProviders}
                providers={draft.providers ?? undefined} stopAtFirst={draft.stopAtFirst} sent={m.sent}
                update={patch => update(providersPatch(draft, patch))} />
            </AccordionSection>
          )}

          {card.preset === 'verified_email' && (
            <AccordionSection title="Email checks" summary={acceptSummary(draft.emailChecks.accept)}>
              <EmailChecksPane value={draft.emailChecks} onChange={emailChecks => update({ emailChecks })} />
            </AccordionSection>
          )}

          {draft.list && (
            <ListSetupSection sheetId={p.sheetId} tool={m.tool} list={draft.list} updateList={m.updateList}
              columns={p.columns} sheets={m.sheets} sent={m.sent} destProblem={m.listDest ?? destError}
              column={more ? draft.columnName.trim() : null} active={p.active} />
          )}
          {(!draft.list || draft.outputs.length > 0) && (
            // A list job's other fields can fill this row too (all off at first).
            <AccordionSection title={draft.list ? 'Outputs in this sheet' : 'Outputs'}
              summary={outputsSummary(draft.outputs)} defaultOpen={!draft.list}>
              <OutputsPane outputs={draft.outputs} onChange={outputs => update({ outputs })} />
              {m.outputNameProblem && <p className="text-xs text-red-600">{m.outputNameProblem}</p>}
            </AccordionSection>
          )}

          <AccordionSection title="Rows and limits" defaultOpen={more} summary={rowsSummary}>
            <RowsLimitsPane sheetId={p.sheetId} active={p.active}
              draft={draft} update={update} counts={m.counts} continuing={more} byStatus={m.byStatus}
              columns={p.columns} defaultMaxCostPerRow={est?.defaultMaxCostPerRowUsd ?? null}
              defaultSpendLimit={quotedLimit({ draft: { ...draft, spendLimitUsd: null }, estimate: est, unpriced: billed,
                reuse: m.reuse })} billedBy={billed ? m.ownKeyProvider : null}
              hasWebhook={!!m.data.setup?.hasWebhook} dailyLimitUsd={est?.dailyLimit.limitUsd ?? null}
              reuseDays={m.reuseDays} single={m.tool?.kind === 'single'} />
          </AccordionSection>

          <EstimateBox estimate={est} loading={m.estimate.loading} error={m.estimate.error} rows={m.rows}
            balance={m.data.balance} spendLimit={draft.spendLimitUsd} missNote={m.missNote} ownKeys={m.ownKeys}
            blocked={m.blocked} unpriced={m.unpriced} ownKeySingle={m.ownKeySingle} ownKeyProvider={m.ownKeyProvider}
            listDest={m.listDestName} reuse={m.reuse} />
        </>
      )}

      <RunButtons sheetId={p.sheetId} draft={draft} rows={m.rows} counts={m.counts}
        selectedRows={p.selectedRows} rowGeneration={p.rowGeneration} order={m.order} estimate={est}
        problem={problem} fullProblem={m.fullProblem} unpriced={billed} onCancel={p.onCancel}
        onStarted={p.onStarted} onSaved={p.onSaved} listDest={m.listDestName} reuse={m.reuse}
        onFieldError={(field, message) => { if (field === 'destName') setDestError(message) }} />
    </div>
  )
}
