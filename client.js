window.__ModuleLoader__.load({
  id: '@local/dsh-async',
  factory(require) {
    const { createElement: h, useEffect, useId, useState, useSyncExternalStore } = require('react')
    const fields = [
      { name: 'workerInstructions', label: 'Worker instructions', multiline: true, hint: 'Applies to each request and follow-up. DSH adds the destination and current task context.' },
      { name: 'intervalMinutes', label: 'Scan interval (minutes)', numeric: true, hint: 'Minutes between scans. A scan also runs two seconds after the plugin loads.' },
      { name: 'timeoutMinutes', label: 'Worker timeout (minutes)', numeric: true, hint: 'After this time the worker stops and posts a short failure.' },
      { name: 'workspaceTitle', label: 'Workspace name', hint: 'The workspace that holds the private sessions. A new name applies on the next scan.' },
      { name: 'workerPreset', label: 'Worker preset', hint: 'DSH agent preset used when a new worker session starts.' },
      { name: 'todoistOwnerId', label: 'Todoist user ID', hint: 'Only private tasks created by this Todoist user ID are accepted.' },
      { name: 'githubOwner', label: 'GitHub owner', hint: 'Only issues and PRs by this GitHub login in their own repositories are accepted.' },
      { name: 'label', label: 'Source label', hint: 'Label name used by both sources. Todoist displays the same label as @dsh.' },
    ]
    const css = `
      .da-page{display:grid;gap:12px;max-width:760px;color:var(--dsw-alias-label-primary)}
      .da-page h2{margin:0;font-size:20px}
      .da-lede,.da-hint,.da-note,.da-status{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.45}
      .da-field{display:grid;gap:6px;margin:0 0 14px}
      .da-field label{font-weight:600}
      .da-field input,.da-field select,.da-field textarea{box-sizing:border-box;width:100%;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:8px 10px;font:inherit}
      .da-field textarea{min-height:130px;resize:vertical}
      .da-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
      .da-actions button{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:7px 12px;cursor:pointer;font:inherit}
      .da-actions button[type=submit]{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-layer-1);border-color:transparent}
      .da-actions button:disabled{opacity:.5;cursor:default}
      .da-link{justify-self:start;border:0;background:none;color:var(--dsw-alias-brand-primary);cursor:pointer;padding:0;font:inherit}
    `
    return {
      inject: ['slots', 'configForms', 'remote', 'remote.models'],
      apply(ctx) {
        const form = ctx.configForms.get('dsh-async')
        const subscribe = listener => form.subscribe(listener)
        const getSnapshot = () => form.getSnapshot()
        const loadCatalog = () => ctx.remote.models.catalog()
        function AsyncSettings() {
          const state = useSyncExternalStore(subscribe, getSnapshot)
          const baseId = useId()
          const [draft, setDraft] = useState(null)
          const [model, setModel] = useState('')
          const [effort, setEffort] = useState('')
          const [groups, setGroups] = useState(null)
          const [modelError, setModelError] = useState('')
          const [attempt, setAttempt] = useState(0)
          const [saving, setSaving] = useState(false)
          const [status, setStatus] = useState('')
          const value = state.value
          useEffect(() => {
            if (!value) return
            setDraft(Object.fromEntries(fields.map(field => [field.name, String(value[field.name] ?? '')])))
            setModel(`${value.workerProvider}/${value.workerModel}`)
            setEffort(value.workerEffort ?? '')
          }, [state.revision, state.status])
          useEffect(() => {
            let live = true
            setModelError('')
            loadCatalog().then(result => {
              if (!live) return
              if (!result.ok) throw new Error(result.error.message)
              setGroups(result.value.groups)
            }).catch(error => { if (live) setModelError(error?.message ?? String(error)) })
            return () => { live = false }
          }, [attempt])
          if (state.status === 'loading' || !value) return h('p', { className: 'da-note' }, 'Loading Async replies settings...')
          if (state.status === 'unavailable' || !state.writable) return h('p', { className: 'da-note' }, 'These settings are unavailable in this profile.')
          const currentModel = `${value.workerProvider}/${value.workerModel}`
          const selected = groups?.find(group => group.id === model.split('/')[0])?.models.find(entry => entry.id === model.slice(model.indexOf('/') + 1))
          const efforts = selected?.reasoning?.efforts ?? []
          const defaultEffort = model === 'openai-codex/gpt-6.3-astra' ? 'xhigh' : selected?.reasoning?.defaultEffort
          const reset = () => {
            setDraft(Object.fromEntries(fields.map(field => [field.name, String(value[field.name] ?? '')])))
            setModel(currentModel)
            setEffort(value.workerEffort ?? '')
            setStatus('')
          }
          const save = async event => {
            event.preventDefault()
            setStatus('')
            if (!draft) return
            const ops = []
            for (const field of fields) {
              const raw = draft[field.name] ?? ''
              let next = raw
              if (field.numeric) {
                next = Number(raw)
                if (!Number.isFinite(next) || next < 1) { setStatus(`Enter a number of at least 1 for ${field.label}.`); return }
              }
              if (next !== value[field.name]) ops.push({ op: 'set', path: [field.name], value: next })
            }
            const slash = model.indexOf('/')
            const provider = slash < 0 ? value.workerProvider : model.slice(0, slash)
            const modelId = slash < 0 ? value.workerModel : model.slice(slash + 1)
            if (provider !== value.workerProvider) ops.push({ op: 'set', path: ['workerProvider'], value: provider })
            if (modelId !== value.workerModel) ops.push({ op: 'set', path: ['workerModel'], value: modelId })
            if (effort !== (value.workerEffort ?? '')) ops.push({ op: 'set', path: ['workerEffort'], value: effort })
            if (!ops.length) { setStatus('No changes.'); return }
            setSaving(true)
            try {
              const ok = await form.mutate(ops)
              setStatus(ok ? 'Saved.' : 'Could not save. Check the values and try again.')
            } catch (error) { setStatus(error?.message ?? 'Could not save.') } finally { setSaving(false) }
          }
          const write = event => setDraft(current => ({ ...current, [event.target.name]: event.target.value }))
          return h('section', { className: 'da-page' },
            h('style', null, css),
            h('h2', null, 'Async replies'),
            h('p', { className: 'da-lede' }, 'Options shared by the Todoist and GitHub components. Changes apply on the next scan or worker turn.'),
            h('form', { className: 'da-form', onSubmit: save },
              h('div', { className: 'da-field' },
                h('label', { htmlFor: `${baseId}-model` }, 'Worker model'),
                h('select', { id: `${baseId}-model`, value: model, disabled: saving, onChange: event => { setModel(event.target.value); setEffort('') } },
                  !selected ? h('option', { value: model }, model || 'Choose a model') : null,
                  (groups ?? []).map(group => h('optgroup', { key: group.id, label: group.name },
                    group.models.map(entry => { const key = `${group.id}/${entry.id}`; return h('option', { key, value: key }, entry.name) })))
                ),
                h('p', { className: 'da-hint' }, 'Loaded from the same model catalog as the chat composer.'),
                modelError ? h('p', { className: 'da-note', role: 'status' }, `Could not load models: ${modelError}`) : null,
                h('button', { type: 'button', className: 'da-link', onClick: () => setAttempt(n => n + 1) }, 'Reload model list')
              ),
              efforts.length > 0 && h('div', { className: 'da-field' },
                h('label', { htmlFor: `${baseId}-effort` }, 'Thinking effort'),
                h('select', { id: `${baseId}-effort`, value: effort, disabled: saving, onChange: event => setEffort(event.target.value) },
                  h('option', { value: '' }, defaultEffort ? `Default (${defaultEffort})` : 'Model default'),
                  efforts.map(({ id, name }) => h('option', { key: id, value: id }, name))
                )
              ),
              fields.map(field => h('div', { className: 'da-field', key: field.name },
                h('label', { htmlFor: `${baseId}-${field.name}` }, field.label),
                h(field.multiline ? 'textarea' : 'input', {
                  id: `${baseId}-${field.name}`, name: field.name, value: draft?.[field.name] ?? '', disabled: saving,
                  type: field.multiline ? undefined : field.numeric ? 'number' : 'text', min: field.numeric ? 1 : undefined, step: field.numeric ? 1 : undefined,
                  onChange: write,
                }),
                h('p', { className: 'da-hint' }, field.hint)
              )),
              h('div', { className: 'da-actions' },
                h('button', { type: 'submit', disabled: saving }, saving ? 'Saving...' : 'Save changes'),
                h('button', { type: 'button', disabled: saving, onClick: reset }, 'Discard'),
                status ? h('span', { className: 'da-status', role: 'status' }, status) : null
              )
            )
          )
        }
        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section', id: 'dsh-async', order: 60, label: 'Async replies',
        }, AsyncSettings)))
      },
    }
  },
})
