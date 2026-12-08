import { expect, test } from 'claude-code/testing'

import { blend, cellWidth, DEFAULT_STYLE, expandTabs, isStyle, literalRegions, numberWidth, styleSpec, syntaxOf, TERMINAL_BG, wordSpans } from './look'
import { MAX_CHANGES } from './intraline'

const texts = (spans: { text: string; changed: boolean }[]) => spans.map(s => (s.changed ? `[${s.text}]` : s.text)).join('')
const plainOf = (spans: { text: string; plain?: true }[]) => spans.filter(s => s.plain).map(s => s.text).join('')

test('1 行の中で離れた 2 か所が変わったときは、2 か所を別々に塗る', () => {
  const { before, after } = wordSpans('const x = foo(a, b)', 'const x = bar(a, c)')
  expect(texts(before)).toBe('const x = [foo](a, [b])')
  expect(texts(after)).toBe('const x = [bar](a, [c])')
})

test('変わった部分の間が空白と記号だけなら、1 つにまとめて塗る', () => {
  expect(texts(wordSpans('x + y', 'p + q').after)).toBe('[p + q]')
})

test('変わった部分が多すぎる行は、最初から最後までを 1 つにまとめて塗る', () => {
  const line = (name: string) => Array.from({ length: MAX_CHANGES + 2 }, (_, i) => `${name}${i} = 1`).join(', ')
  const { after } = wordSpans(line('x'), line('y'))
  expect(after.filter(s => s.changed)).toHaveLength(1)
  expect(texts(after)).toBe(`[${line('y').slice(0, -' = 1'.length)}] = 1`)
})

test('文字列の中だけが変わったときは、変わった語だけを塗り、その文字列は構文の色を付けずに描く', () => {
  const { before, after } = wordSpans("  const mark = '?'", "  const mark = '!'", '/a.ts')
  expect(texts(before)).toBe("  const mark = '[?]'")
  expect(texts(after)).toBe("  const mark = '[!]'")
  expect(plainOf(after)).toBe("'!'")
  const greet = wordSpans("  greet('Good morning')", "  greet('Good evening')", '/a.ts').after
  expect(texts(greet)).toBe("  greet('Good [evening]')")
  expect(plainOf(greet)).toBe("'Good evening'")
})

test('文字列ごと変わったときと、文章のファイルでは、構文の色を付けたまま描く', () => {
  const whole = wordSpans("f('a')", 'f(b)', '/a.ts')
  expect(texts(whole.before)).toBe("f(['a'])")
  expect(plainOf(whole.before)).toBe('')
  expect(plainOf(wordSpans("x = 'a'", "x = 'b'", '/notes.md').after)).toBe('')
})

test('変わった部分は、語と書記素の途中で切らない', () => {
  expect(texts(wordSpans('count = total + 1', 'count = total + 10').after)).toBe('count = total + [10]')
  expect(texts(wordSpans('const userName = a', 'const userId = a').after)).toBe('const [userId] = a')
  expect(texts(wordSpans('éx', 'èx').after)).toBe('[èx]')
  expect(texts(wordSpans('👨‍👩‍👧 a', '👨‍👩‍👦 a').after)).toBe('[👨‍👩‍👦] a')
  expect(texts(wordSpans('a 🍎', 'a 🍏').after)).toBe('a [🍏]')
  expect(texts(wordSpans('café', 'cofé').after)).toBe('[cofé]')
  expect(texts(wordSpans('xé y', 'xè y').after)).toBe('[xè] y')
})

test('漢字とかなは 1 文字ずつ比べる', () => {
  expect(texts(wordSpans('設定を読む', '値を書く').after)).toBe('[値]を[書く]')
})

test('コメントの中が変わったときは、変わった語だけを塗り、そのコメントは構文の色を付けずに描く', () => {
  const slash = wordSpans('x = 1 // old note', 'x = 1 // new note', '/a.ts').after
  expect(texts(slash)).toBe('x = 1 // [new] note')
  expect(plainOf(slash)).toBe('// new note')
  expect(plainOf(wordSpans('x = 1  # old', 'x = 1  # new', '/a.py').after)).toBe('# new')
})

test('文章のファイルでは、URL の // をコメントとみなさない', () => {
  const { after } = wordSpans('see https://example.com/a/b for v1', 'see https://example.com/a/b for v2', '/README.md')
  expect(texts(after)).toBe('see https://example.com/a/b for [v2]')
  expect(plainOf(after)).toBe('')
})

test('文字列と行コメントの範囲は、文字列の中の // や、語の途中の # を区切りとみなさない', () => {
  expect(literalRegions("u = 'http://a", { comment: '//' })).toEqual([{ from: 4, to: 13 }])
  expect(literalRegions('u = 1 // c', { comment: '//' })).toEqual([{ from: 6, to: 10 }])
  expect(literalRegions("u = 'a\\'b' + c", { comment: '//' })).toEqual([{ from: 4, to: 10 }])
  expect(literalRegions('a#b # c', { comment: '#' })).toEqual([{ from: 4, to: 7 }])
})

test('文字列とコメントの書き方は拡張子かファイル名で決め、文章のファイルには決めず、知らない種類は文字列だけを扱う', () => {
  expect(syntaxOf('/x/a.ts')).toEqual({ comment: '//' })
  expect(syntaxOf('/x/App.vue')).toEqual({ comment: '//' })
  expect(syntaxOf('/x/Makefile')).toEqual({ comment: '#' })
  expect(syntaxOf('/x/.zshrc')).toEqual({ comment: '#' })
  expect(syntaxOf('/x/q.sql')).toEqual({ comment: '--' })
  expect(syntaxOf('/x/README.md')).toBe(null)
  expect(syntaxOf('/x/notes.txt')).toBe(null)
  expect(syntaxOf('/x/a.json')).toEqual({ comment: null })
  expect(syntaxOf('/x/a.unknown')).toEqual({ comment: null })
})

test('片方にしかない部分は、もう片方では変わった部分が空になる', () => {
  expect(wordSpans('foo()', 'foo(bar)')).toEqual({
    before: [{ text: 'foo()', changed: false }],
    after: [
      { text: 'foo(', changed: false },
      { text: 'bar', changed: true },
      { text: ')', changed: false },
    ],
  })
})

test('先頭と末尾が重なる繰り返しでも、文字を二重に数えない', () => {
  const { before, after } = wordSpans('aa', 'aaa')
  expect(before.map(s => s.text).join('')).toBe('aa')
  expect(after.map(s => s.text).join('')).toBe('aaa')
})

test('行番号の欄は最大の桁数にそろえる', () => {
  expect(numberWidth([9, 10, 100])).toBe(3)
  expect(numberWidth([])).toBe(1)
})

test('既定の案は変わった部分を塗る案で、知らない色の名前は受け付けず、既定の案に落とす', () => {
  expect(DEFAULT_STYLE).toBe('word')
  expect(styleSpec(DEFAULT_STYLE).word).toBeDefined()
  expect(isStyle('word')).toBe(true)
  expect(isStyle('original')).toBe(false)
  expect(styleSpec('original' as never).id).toBe(DEFAULT_STYLE)
})

test('淡い色は端末の背景に緑と赤を重ねた色で、背景より明るい', () => {
  expect(blend('#282828', '#2ea043', 0.15)).toBe('#293a2c')
  expect(blend('#282828', '#f85149', 0.15)).toBe('#472e2d')
  const lightness = (hex: string) => [1, 3, 5].reduce((sum, i) => sum + parseInt(hex.slice(i, i + 2), 16), 0)
  for (const id of ['soft', 'faint', 'word'] as const) {
    const { line } = styleSpec(id)
    expect(lightness(line.add!)).toBeGreaterThan(lightness(TERMINAL_BG))
    expect(lightness(line.del!)).toBeGreaterThan(lightness(TERMINAL_BG))
  }
})

test('全角の文字は 2 列、半角は 1 列で数え、タブは 4 つの空白に開く', () => {
  expect(cellWidth("const a = 'あ'")).toBe(14)
  expect(cellWidth('ｱa')).toBe(2)
  expect(expandTabs('\tx')).toBe('    x')
})

test('絵文字は 2 列、結合文字とゼロ幅の文字は 0 列で、見た目の 1 文字ごとに数える', () => {
  expect(cellWidth('✅⭐❌')).toBe(6)
  expect(cellWidth('✔')).toBe(1)
  expect(cellWidth('❤️')).toBe(2)
  expect(cellWidth('👨‍👩‍👧')).toBe(2)
  expect(cellWidth('🇯🇵')).toBe(2)
  expect(cellWidth('e\u0301')).toBe(1)
  expect(cellWidth('a\u200bb')).toBe(2)
  expect(cellWidth('𠮷')).toBe(2)
  expect(cellWidth('\u06001')).toBe(1)
})


test('絵文字のサロゲートペアの途中で変わった部分を切らない', () => {
  const { before, after } = wordSpans('x 😀', 'x 😃')
  expect(texts(before)).toBe('x [😀]')
  expect(texts(after)).toBe('x [😃]')
})
