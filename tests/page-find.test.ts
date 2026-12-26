import { expect, it, vi } from 'vitest'
import { PageSearch, revealDelta } from '../src/renderer/src/lib/page-find'

it('discards interim, late and cancelled results and clears the selection on close', () => {
  let id = 0
  const target = { findInPage: vi.fn(() => ++id), stopFindInPage: vi.fn() }
  const search = new PageSearch(target)
  const match = {
    requestId: 1,
    activeMatchOrdinal: 1,
    matches: 2,
    finalUpdate: true,
    selectionArea: { x: 0, y: 0, width: 11, height: 20 }
  }
  expect(search.find('', false, true)).toBe(false)
  expect(target.findInPage).not.toHaveBeenCalled()
  expect(search.find('桌', false, true)).toBe(true)
  expect(target.findInPage).toHaveBeenCalledWith('桌', {
    forward: true,
    findNext: true,
    matchCase: false
  })
  expect(search.accept({ ...match, finalUpdate: false })).toBeUndefined()
  expect(search.accept(match)).toBe(match)
  search.find('桌', false, false)
  expect(target.findInPage).toHaveBeenLastCalledWith('桌', {
    forward: false,
    findNext: false,
    matchCase: false
  })
  expect(search.accept(match)).toBeUndefined()
  search.stop()
  expect(search.accept({ ...match, requestId: 2 })).toBeUndefined()
  search.find('Desk', true, true)
  expect(target.findInPage).toHaveBeenLastCalledWith('Desk', {
    forward: true,
    findNext: true,
    matchCase: true
  })
  search.stop()
  search.stop()
  expect(target.stopFindInPage).toHaveBeenCalledTimes(2)
  expect(target.stopFindInPage).toHaveBeenCalledWith('clearSelection')
})

it('tolerates a detached or crashed guest until a new document takes over', () => {
  const fail = () => {
    throw Error('gone')
  }
  const target = { findInPage: vi.fn(() => 8), stopFindInPage: fail }
  const search = new PageSearch(target)
  search.find('text', false, true)
  target.findInPage.mockImplementation(fail)
  expect(search.find('text', false, false)).toBe(false)
  expect(() => search.stop()).not.toThrow()
})

it('only scrolls the outer simulator for off-canvas matches', () => {
  expect(revealDelta(12, 20, 410)).toBe(0)
  expect(revealDelta(390, 20, 410)).toBe(0)
  expect(revealDelta(398, 20, 410)).toBe(203)
  expect(revealDelta(-5, 20, 410)).toBe(-200)
  expect(revealDelta(600, 500, 410)).toBe(600)
  expect(revealDelta(0, 0, 0)).toBe(0)
})
