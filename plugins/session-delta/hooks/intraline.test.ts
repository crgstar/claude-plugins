import { expect, test } from 'claude-code/testing'

import { alignLines, likeness, lineChanges, sideBySide, tokenize } from './intraline'

test('語・空白の並び・記号は 1 つずつのトークンにし、漢字とかなは 1 文字ずつに分ける', () => {
  expect(tokenize('foo(a, b) 設定を').map(t => t.text)).toEqual(['foo', '(', 'a', ',', ' ', 'b', ')', ' ', '設', '定', 'を'])
  expect(tokenize('ab  c').map(t => t.at)).toEqual([0, 2, 4])
})

test('変わった部分の範囲は、片方にしかない部分をもう片方では持たない', () => {
  expect(lineChanges('foo()', 'foo(bar)')).toEqual({ before: [], after: [{ from: 4, to: 7 }] })
  expect(lineChanges('a b c', 'a x c')).toEqual({ before: [{ from: 2, to: 3 }], after: [{ from: 2, to: 3 }] })
})

test('似ている行は似ている度合いを返し、似ていない行と、短い行が長い行の一部と合うだけの組は 0', () => {
  expect(likeness('const a = 1', 'const a = 2')).toBeGreaterThan(0.5)
  expect(likeness('return x', 'if (y) {')).toBe(0)
  expect(likeness('}', 'foo(a, b, c, d, e) }')).toBe(0)
  expect(likeness('    ', '')).toBeGreaterThan(0)
})

test('空白だけの行どうしの対は、中身のある行どうしの対より優先しない', () => {
  expect(alignLines(['', 'const total = price * count'], ['const total = price * count + tax', ''])).toEqual([[1, 0]])
})

test('短い方の行がほぼ残っていれば、後ろに文を足して長くなった行も対にする', () => {
  expect(likeness('URL をユーザに返す。', 'URL をユーザに返す。下書きの公開 (`gh pr ready`) は、ユーザに言われてから行う。')).toBeGreaterThan(0)
})

test('長い行どうしも、順序を見ない数え方で似ている度合いを測る', () => {
  const words = Array.from({ length: 120 }, (_, i) => `w${i}`)
  expect(likeness(words.join(' '), [...words.slice(0, 60), 'inserted', ...words.slice(60)].join(' '))).toBeGreaterThan(0.9)
})

test('間に行を足しても、似ている行どうしを順序を保って対にする', () => {
  expect(
    alignLines(
      ['const name = user.name', 'const age = user.age'],
      ['const name = user.fullName', 'const email = user.email', 'const age = user.age ?? 0'],
    ),
  ).toEqual([
    [0, 0],
    [1, 2],
  ])
  expect(alignLines(['return x'], ['if (y) {'])).toEqual([])
  expect(alignLines([], ['a'])).toEqual([])
})

test('行が多すぎるときは、同じ位置の行どうしを、似ていれば対にする', () => {
  const dels = Array.from({ length: 30 }, (_, i) => `const v${i} = ${i}`)
  const adds = dels.map((d, i) => (i === 3 ? 'return x' : `${d}0`))
  const pairs = alignLines(dels, adds)
  expect(pairs).toHaveLength(29)
  expect(pairs.some(([d]) => d === 3)).toBe(false)
})

test('左右に並べる行は、対を同じ行に置き、対の間に余った削除と追加を前から順に同じ行に並べる', () => {
  expect(sideBySide(2, 3, [[0, 0], [1, 2]])).toEqual([
    { del: 0, add: 0, paired: true },
    { del: null, add: 1, paired: false },
    { del: 1, add: 2, paired: true },
  ])
  expect(sideBySide(2, 1, [])).toEqual([
    { del: 0, add: 0, paired: false },
    { del: 1, add: null, paired: false },
  ])
})
