import { expect, it, vi } from 'vitest'
import type { AssetSummary } from '@/lib/bindings'
import type { AssetMetaLite } from '@/stores/AssetBoxStore'
import { createRelationScorer, sortAssets } from './assetOrder'

const list = ['a', 'b', 'c', 'd'].map<AssetSummary>((id) => ({
  id,
  name: id,
  creator: '',
  assetType: 'Avatar',
  hasMemo: false,
  dependencies: [],
  boothItemId: 123,
  imageFilename: 'image.png',
  publishedAt: 123,
}))
const baseMeta: AssetMetaLite = {
  name: '',
  creator: '',
  assetType: 'Avatar',
  category: '',
  tags: [],
  supportedAvatars: [],
  dependencies: [],
  boothItemId: null,
  boothUrl: '',
  createdAt: 0,
  publishedAt: null,
}
const dates = { a: '2025-01-01', b: 'invalid', c: '2025-01-01' }
const meta = {
  b: { ...baseMeta, createdAt: 5, tags: ['x'] },
}

it('preserves ties and input, parsing each supplied date once', () => {
  const parse = vi.spyOn(Date, 'parse')
  try {
    expect(sortAssets(list, 'default', dates, meta)).toBe(list)
    expect(parse).not.toHaveBeenCalled()
    const result = sortAssets(list, 'added_desc', dates, meta)
    expect(parse).toHaveBeenCalledTimes(3)
    expect(result.map((a) => a.id)).toEqual(['a', 'c', 'b', 'd'])
  } finally {
    parse.mockRestore()
  }
  expect(sortAssets(list, 'added_asc', dates, meta).map((a) => a.id)).toEqual([
    'd',
    'b',
    'a',
    'c',
  ])
  expect(list.map((a) => a.id)).toEqual(['a', 'b', 'c', 'd'])
})

it('uses relevance scores or metadata before dates', () => {
  expect(sortAssets(list, 'relevance', dates, meta)[0].id).toBe('b')
  const scores = new Map([['d', 10]])
  expect(
    sortAssets(list, 'relevance', dates, meta, scores).map((a) => a.id),
  ).toEqual(['d', 'b', 'a', 'c'])
})

it('reads anchor tags once and preserves relation weights', () => {
  const tags = vi.fn(() => [' X '])
  const score = createRelationScorer(list[0], {
    ...baseMeta,
    get tags() {
      return tags()
    },
  })
  expect(score(list[0], undefined)).toBe(1000)
  expect(
    score(list[1], { ...baseMeta, tags: ['x', 'X'], dependencies: ['a'] }),
  ).toBe(120)
  expect(score(list[2], undefined)).toBe(0)
  expect(tags).toHaveBeenCalledTimes(1)
})
