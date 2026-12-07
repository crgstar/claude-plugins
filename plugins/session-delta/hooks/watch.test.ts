import { expect, test } from 'claude-code/testing'

import { bashChange, commandPaths, KnownFiles, normalizePath, parseBashEdit, sameSig, splitByDir, type Before, type Remembered } from './watch'

test('コマンドから絶対パスを出てきた順に重ねずに拾い、~ と $HOME は家のフォルダに直す', () => {
  const command = [
    'F=/Users/u/r/.local/a.md; D=/tmp/s;',
    'cp "$F" "$D/before.md"; node "$D/fix.cjs" "$F"',
    "grep -n x '/Users/u/r/.local/a.md' ~/notes.md $HOME/b.txt ${HOME}/c.txt > /tmp/out.txt",
    'sed -n 1p /etc/hosts,',
  ].join(' && ')
  expect(commandPaths(command, '/Users/u')).toEqual([
    '/Users/u/r/.local/a.md',
    '/tmp/s',
    '/Users/u/notes.md',
    '/Users/u/b.txt',
    '/Users/u/c.txt',
    '/tmp/out.txt',
    '/etc/hosts',
  ])
})

test('URL の中、相対パス、変数で始まるパスは拾わず、ワイルドカードと変数の手前で切る', () => {
  expect(commandPaths('curl https://example.com/a/b; cat src/a.ts "$D/x" ./b.ts', '/h')).toEqual([])
  expect(commandPaths('ls /r/src/*.ts /r/$NAME/x', '/h')).toEqual(['/r/src', '/r'])
})

test('. と .. を解き、ルートより上に出るパスやルートそのものは捨てる', () => {
  expect(normalizePath('/r/./a/../b.ts')).toBe('/r/b.ts')
  expect(normalizePath('/r/a/')).toBe('/r/a')
  expect(normalizePath('/../x')).toBe(null)
  expect(normalizePath('/')).toBe(null)
})

test('コマンドから拾うパスは上限の数で打ち切る', () => {
  const command = Array.from({ length: 50 }, (_, i) => `/r/f${i}.ts`).join(' ')
  expect(commandPaths(command, '/h', 32)).toHaveLength(32)
})

const sig = (size: number, mtimeMs = 1) => ({ size, mtimeMs })
const text = (t: string, s = sig(t.length)): Remembered => ({ sig: s, text: t })

test('覚えるファイルが数か文字数の上限を超えたら、最も長く触っていないものから忘れる', () => {
  const known = new KnownFiles(3, 10)
  known.set('/a', text('aa'))
  known.set('/b', text('bb'))
  known.set('/c', text('cc'))
  known.set('/a', text('aa'))
  known.set('/d', text('dd'))
  expect(known.paths()).toEqual(['/c', '/a', '/d'])
  known.set('/e', text('eeeeeeee'))
  expect(known.paths()).toEqual(['/d', '/e'])
  known.set('/f', { sig: sig(9), text: null, note: 'binary' })
  expect(known.paths()).toEqual(['/d', '/e', '/f'])
  known.set('/g', text('eeeeeeeeeeee'))
  expect(known.paths()).toEqual(['/g'])
})

test('大きさか更新時刻（ms 未満は切り捨て）が違えば、別の状態とみなす。無い同士は同じ', () => {
  expect(sameSig(sig(1, 5), sig(1, 5))).toBe(true)
  expect(sameSig(sig(1, 5.25), sig(1, 5))).toBe(true)
  expect(sameSig(sig(1, 5), sig(2, 5))).toBe(false)
  expect(sameSig(sig(1, 5), sig(1, 6))).toBe(false)
  expect(sameSig(null, null)).toBe(true)
  expect(sameSig(null, sig(0))).toBe(false)
})

test('同じフォルダに決めた数以上あるパスはフォルダごとにまとめ、残りは 1 つずつ調べる', () => {
  const { dirs, single } = splitByDir(['/r/a', '/r/b', '/r/c', '/s/x', '/r/d/e', '/top'], 3)
  expect([...dirs]).toEqual([['/r', ['/r/a', '/r/b', '/r/c']]])
  expect(single).toEqual(['/s/x', '/r/d/e', '/top'])
  expect([...splitByDir(['/a', '/b'], 2).dirs]).toEqual([['/', ['/a', '/b']]])
})

const before = (held: Remembered | null, s = held?.sig ?? null): Before => ({ path: '/r/a.md', sig: s, held })
const HUNKS = [{ oldStart: 1, newStart: 1, lines: ['-a', '+b'] }]

test('前後の中身が両方あれば差分を、同じなら変更なしを返す', () => {
  expect(bashChange(before(text('a\n')), text('b\n', sig(2, 2)), HUNKS)).toEqual({ path: '/r/a.md', hunks: HUNKS })
  expect(bashChange(before(text('a\n')), text('a\n', sig(2, 2)), null)).toBe(null)
  expect(bashChange(before(text('a\n')), text('b\n', sig(2, 2)), null)).toEqual({ path: '/r/a.md', hunks: [], note: 'unavailable' })
})

test('作ったファイルは全行を追加に、消したファイルは全行を削除にして、消したことを添える', () => {
  expect(bashChange(before(null, null), text('n1\nn2\n'), null)).toEqual({ path: '/r/a.md', hunks: [{ oldStart: 0, newStart: 1, lines: ['+n1', '+n2'] }] })
  expect(bashChange(before(text('o1\n')), null, null)).toEqual({ path: '/r/a.md', hunks: [{ oldStart: 1, newStart: 0, lines: ['-o1'] }], note: 'deleted' })
  expect(bashChange(before(null, null), null, null)).toBe(null)
})

test('前か後の中身を比べられないときは、本文なしで理由を添える', () => {
  const binary: Remembered = { sig: sig(9), text: null, note: 'binary' }
  const large: Remembered = { sig: sig(9), text: null, note: 'tooLarge' }
  expect(bashChange(before(text('a\n')), large, null)).toEqual({ path: '/r/a.md', hunks: [], note: 'tooLarge' })
  expect(bashChange(before(binary), text('b\n'), null)).toEqual({ path: '/r/a.md', hunks: [], note: 'binary' })
  expect(bashChange(before(null, null), binary, null)).toEqual({ path: '/r/a.md', hunks: [], note: 'binary' })
  expect(bashChange(before(binary), null, null)).toEqual({ path: '/r/a.md', hunks: [], note: 'deleted' })
})

test('保存した差分は形の合うファイルだけ読み、壊れたものは捨てる', () => {
  const ok = { path: '/r/a.md', hunks: HUNKS }
  expect(parseBashEdit(JSON.stringify({ files: [ok, { path: '/r/b', hunks: [], note: 'deleted' }] }))).toEqual([ok, { path: '/r/b', hunks: [], note: 'deleted' }])
  expect(parseBashEdit(JSON.stringify({ files: [{ path: 1, hunks: [] }, { path: '/r/c', hunks: [], note: 'other' }, ok] }))).toEqual([ok])
  expect(parseBashEdit(JSON.stringify({ files: [{ path: '/r/d', hunks: [{ oldStart: 1 }] }] }))).toEqual([])
  expect(parseBashEdit('{')).toBe(null)
  expect(parseBashEdit('{}')).toBe(null)
})
