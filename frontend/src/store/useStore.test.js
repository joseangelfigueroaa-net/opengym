// Audit run 2 (Dec 2026): data on a device that nobody owns (from before the owner marker) is
// never taken into an existing account on sign-in; creating a profile still adopts it on purpose.
import { test, expect, beforeEach, vi } from 'vitest'

const mem = new Map()
globalThis.localStorage = {
  getItem: k => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)),
  removeItem: k => mem.delete(k), clear: () => mem.clear(), key: i => [...mem.keys()][i] ?? null, get length() { return mem.size }
}
// the store listens for the page going to the background; nothing else of the DOM is needed
vi.stubGlobal('document', { addEventListener() {}, visibilityState: 'visible' })
vi.stubGlobal('fetch', async () => ({ ok: false, status: 401, json: async () => ({}) }))

const legacy = { workouts: [{ id: 'w1', d: '2025-01-01', name: 'Old', entries: [] }], routines: [], bodyweight: [] }
const fresh = async () => { vi.resetModules(); return (await import('./useStore.js')).useStore }

beforeEach(() => { mem.clear(); mem.set('gym_state_v1', JSON.stringify(legacy)) })

test('signing in to an existing account drops owner-less local data', async () => {
  const useStore = await fresh()
  expect(useStore.getState().S.workouts.length).toBe(1)
  useStore.getState().setUser({ id: 'ana', name: 'Ana' })
  expect(useStore.getState().S.workouts.length).toBe(0)
  expect(localStorage.getItem('gym_owner')).toBe('ana')
})

test('creating a profile adopts the device data, as the sign-up screen promises', async () => {
  const useStore = await fresh()
  useStore.getState().setUser({ id: 'ana', name: 'Ana' }, { adopt: true })
  expect(useStore.getState().S.workouts.length).toBe(1)
})

test('the owner signing back in keeps their own data', async () => {
  mem.set('gym_owner', 'ana')
  const useStore = await fresh()
  useStore.getState().setUser({ id: 'ana', name: 'Ana' })
  expect(useStore.getState().S.workouts.length).toBe(1)
})
