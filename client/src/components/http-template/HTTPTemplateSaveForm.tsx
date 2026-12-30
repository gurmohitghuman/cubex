import React, { useState } from 'react'
import { ModalStickyFooter, STICKY_FORM } from '@/components/Modal'

interface SaveFormProps {
  // What went wrong, shown by the buttons with everything typed still there; null once saved.
  onSave: (name: string, description?: string, tags?: string, isDraft?: boolean) => Promise<string | null>
  onCancel: () => void
}

export const HTTPTemplateSaveForm: React.FC<SaveFormProps> = ({ onSave, onCancel }) => {
  const [form, setForm] = useState({ name: '', description: '', tags: '', isDraft: false })
  const [error, setError] = useState<string | null>(null)

  const handleSave = async () => {
    if (!form.name.trim()) return
    setError(null)
    const problem = await onSave(form.name.trim(), form.description.trim() || undefined,
      form.tags.trim() || undefined, form.isDraft)
    if (problem) setError(problem)
    else setForm({ name: '', description: '', tags: '', isDraft: false })
  }

  return (
    <div className={STICKY_FORM}>
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Name *</label>
          <input
            type="text"
            value={form.name}
            onChange={(e) => { setError(null); setForm(prev => ({ ...prev, name: e.target.value })) }}
            placeholder="e.g., Debounce API, Company Enrichment…"
            className="input w-full"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Description</label>
          <textarea
            value={form.description}
            onChange={(e) => setForm(prev => ({ ...prev, description: e.target.value }))}
            placeholder="What this request does…"
            rows={3}
            className="input w-full h-28"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Tags</label>
          <input
            type="text"
            value={form.tags}
            onChange={(e) => setForm(prev => ({ ...prev, tags: e.target.value }))}
            placeholder="email, validation, enrichment (comma-separated)"
            className="input w-full"
          />
          <p className="text-xs text-gray-500 mt-1">Separate multiple tags with commas</p>
        </div>
        <div className="flex items-center">
          <input
            type="checkbox"
            id="isDraft"
            checked={form.isDraft}
            onChange={(e) => setForm(prev => ({ ...prev, isDraft: e.target.checked }))}
            className="mr-2 border-gray-300 text-cube-black focus:ring-black"
          />
          <label htmlFor="isDraft" className="text-sm text-gray-700">
            Save as draft (it won&apos;t appear in the list)
          </label>
        </div>
      </div>
      <ModalStickyFooter error={error}>
        <button onClick={onCancel} className="btn-secondary">Cancel</button>
        <button onClick={handleSave} className="btn-primary">Save request</button>
      </ModalStickyFooter>
    </div>
  )
}
