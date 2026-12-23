import test from 'node:test'
import assert from 'node:assert/strict'

test('client module registers the Async replies settings section', async () => {
  const previous = globalThis.window
  let loaded
  globalThis.window = { __ModuleLoader__: { load(module) { loaded = module } } }
  try {
    await import('../client.js')
    assert.equal(loaded.id, '@local/dsh-async')
    const plugin = loaded.factory(() => ({
      createElement() {}, useEffect() {}, useId() {}, useState() {}, useSyncExternalStore() {},
    }))
    assert.ok(plugin.inject.includes('configForms'))
    assert.ok(plugin.inject.includes('remote.models'))
    let registered
    const ctx = {
      effect(fn) { fn() },
      slots: {
        inject(name, fn) { assert.equal(name, 'settings.section'); return fn() },
        register(options, component) { registered = { options, component }; return () => {} },
      },
      configForms: { get(ns) { assert.equal(ns, 'dsh-async'); return {} } },
      remote: { models: { catalog() {} } },
    }
    plugin.apply(ctx)
    assert.equal(registered.options.name, 'settings.section')
    assert.equal(registered.options.id, 'dsh-async')
    assert.equal(typeof registered.component, 'function')
  } finally {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  }
})
