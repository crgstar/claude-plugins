import { expect, test } from 'claude-code/testing'

import { checkLedger, encodedLength, extractLinks, fitLedger, linkName, linkPage, mergeLinks, nameOf, trimBare } from './links'

const hrefs = (text: string) => extractLinks(text).map(l => l.href)

test('地の文の URL は、直後に続く日本語・句読点・かぎ括弧を含めない', () => {
  expect(hrefs('詳しくは https://example.com/a を参照')).toEqual(['https://example.com/a'])
  expect(hrefs('https://example.com/aを見てください。')).toEqual(['https://example.com/a'])
  expect(hrefs('「https://example.com/b」と（https://example.com/c）')).toEqual(['https://example.com/b', 'https://example.com/c'])
  expect(hrefs('See https://example.com/d. Then https://example.com/e, and https://example.com/f!')).toEqual([
    'https://example.com/d',
    'https://example.com/e',
    'https://example.com/f',
  ])
})

test('閉じ括弧は、URL の中に対になる開き括弧が無いときだけ外す', () => {
  expect(trimBare('https://en.wikipedia.org/wiki/Fish_(food)')).toBe('https://en.wikipedia.org/wiki/Fish_(food)')
  expect(trimBare('https://example.com/a)')).toBe('https://example.com/a')
  expect(trimBare('https://example.com/a).')).toBe('https://example.com/a')
  expect(hrefs('(see https://example.com/x)')).toEqual(['https://example.com/x'])
  expect(hrefs('{url: https://example.com/a}')).toEqual(['https://example.com/a'])
  expect(hrefs(String.raw`\href{https://example.com/a}{名前}`)).toEqual(['https://example.com/a'])
  expect(hrefs('{a: https://example.com/a},{b: 1}')).toEqual(['https://example.com/a'])
})

test('{ と } を含むもの（URI テンプレート）は、どの書き方でも拾わない', () => {
  expect(hrefs('GET https://api.example.com/users/{id}/posts')).toEqual([])
  expect(hrefs('[一覧](https://api.example.com/{owner}) と <https://example.com/{x}>')).toEqual([])
})

test('インラインコード・強調・<> で囲んだ URL は、囲みの記号を含めない', () => {
  expect(hrefs('`https://example.com/code` と **https://example.com/bold** と <https://example.com/auto>')).toEqual([
    'https://example.com/code',
    'https://example.com/bold',
    'https://example.com/auto',
  ])
})

test('Markdown のリンクは、文字列を名前にし、URL は括弧の中をそのまま使う', () => {
  expect(extractLinks('[PR #12](https://github.com/o/r/pull/12) と [`a.ts`](https://example.com/a.ts "title")')).toEqual([
    { href: 'https://github.com/o/r/pull/12', label: 'PR #12' },
    { href: 'https://example.com/a.ts', label: 'a.ts' },
  ])
  expect(extractLinks('[東京](https://ja.wikipedia.org/wiki/東京)')).toEqual([{ href: 'https://ja.wikipedia.org/wiki/東京', label: '東京' }])
  expect(extractLinks('[https://example.com](https://example.com)')).toEqual([{ href: 'https://example.com' }])
})

test('ホストの無いもの・http(s) 以外・長すぎるものは拾わない', () => {
  expect(hrefs('https:// で始まる URL と ftp://example.com と mailto:a@example.com')).toEqual([])
  expect(hrefs(`https://example.com/${'a'.repeat(2100)}`)).toEqual([])
  expect(hrefs('HTTP://EXAMPLE.COM/A')).toEqual(['HTTP://EXAMPLE.COM/A'])
})

test('長さはパーセントエンコードしたあとで数え、2048 文字を超えるリンクは拾わない', () => {
  expect(encodedLength('https://例.com/a b')).toBe(8 + 9 + 6 + 3 + 1)
  const fits = `https://example.com/${'日'.repeat(225)}aaa`
  expect(encodedLength(fits)).toBe(2048)
  expect(hrefs(`[x](${fits})`)).toEqual([fits])
  expect(hrefs(`[x](${fits}a)`)).toEqual([])
})

test('名前は見えない文字と改行を空白にし、長ければ末尾を … で切る', () => {
  const [link] = extractLinks(`[a​b  c${'x'.repeat(100)}](https://example.com)`)
  expect(link?.label?.startsWith('a b c')).toBe(true)
  expect([...(link?.label ?? '')].length).toBe(80)
  expect(link?.label?.endsWith('…')).toBe(true)
})

test('台帳には Claude の返答のリンクだけを出てきた順に足し、同じリンクは最初の位置のまま名前だけ補う', () => {
  const ledger = mergeLinks({ links: [] }, [
    { role: 'user', text: 'https://example.com/user' },
    { role: 'assistant', text: 'https://example.com/1 と https://example.com/2' },
    { role: 'assistant', text: '[二つ目](https://example.com/2) と https://example.com/3 と https://example.com/1' },
  ])
  expect(ledger.links).toEqual([
    { href: 'https://example.com/1' },
    { href: 'https://example.com/2', label: '二つ目' },
    { href: 'https://example.com/3' },
  ])
})

test('足すものが無ければ、受け取った台帳をそのまま返す', () => {
  const ledger = { links: [{ href: 'https://example.com/1', label: 'one' }] }
  expect(mergeLinks(ledger, [{ role: 'assistant', text: '[別名](https://example.com/1) とリンクなし' }])).toBe(ledger)
  expect(mergeLinks(ledger, [])).toBe(ledger)
})

test('台帳が上限を超えたら古いリンクから外し、外した数を数える', () => {
  const links = Array.from({ length: 10 }, (_, i) => ({ href: `https://example.com/${i}` }))
  const fitted = fitLedger({ links, dropped: 2 }, JSON.stringify({ links: links.slice(4), dropped: 8 }).length + 20)
  expect(fitted.links[0]?.href).toBe('https://example.com/4')
  expect(fitted.dropped).toBe(6)
  const small = { links: links.slice(0, 2) }
  expect(fitLedger(small)).toBe(small)
})

test('ページ 0 は最新の 20 件で、範囲の外のページは端に寄せる', () => {
  expect(linkPage(0, 0)).toEqual({ page: 0, pages: 1, start: 0, end: 0 })
  expect(linkPage(45, 0)).toEqual({ page: 0, pages: 3, start: 25, end: 45 })
  expect(linkPage(45, 2)).toEqual({ page: 2, pages: 3, start: 0, end: 5 })
  expect(linkPage(45, 9)).toEqual({ page: 2, pages: 3, start: 0, end: 5 })
  expect(linkPage(45, -1)).toEqual({ page: 0, pages: 3, start: 25, end: 45 })
})

test('GitHub のリンクは、リポジトリ・PR と Issue の番号・コミット・ブランチを除いたパスで名前を作る', () => {
  const gh = (path: string) => nameOf(`https://github.com${path}`)
  expect(gh('')).toBe('github.com')
  expect(gh('/crgstar')).toBe('crgstar')
  expect(gh('/crgstar/claude-plugins')).toBe('crgstar/claude-plugins')
  expect(gh('/o/r/pull/12')).toBe('o/r #12')
  expect(gh('/o/r/pull/12/files#diff-1')).toBe('o/r #12')
  expect(gh('/o/r/issues/3')).toBe('o/r #3')
  expect(gh('/o/r/commit/0123456789abcdef')).toBe('o/r @ 0123456')
  expect(gh('/crgstar/claude-plugins/tree/main/plugins/session-delta')).toBe('crgstar/claude-plugins › plugins/session-delta')
  expect(gh('/o/r/blob/main/src/a.ts#L10')).toBe('o/r › src/a.ts')
  expect(gh('/o/r/actions/runs/99')).toBe('o/r › actions/runs/99')
})

test('tree と blob のブランチ名は、main などのよくある名前とコミットの SHA のときだけ省き、ほかは URL のとおりに残す', () => {
  const gh = (path: string) => nameOf(`https://github.com${path}`)
  expect(gh('/o/r/blob/0123abc/src/a.ts')).toBe('o/r › src/a.ts')
  expect(gh('/o/r/blob/feature/x/src/a.ts')).toBe('o/r › feature/x/src/a.ts')
  expect(gh('/o/r/tree/feature/x')).toBe('o/r › feature/x')
  expect(gh('/o/r/tree/main')).toBe('o/r › main')
})

test('GitHub 以外は「ホスト › パスの最後の部分」で、エンコードを戻し、www. と資格情報を外し、# の後ろは残す', () => {
  expect(nameOf('https://ja.wikipedia.org/wiki/%E6%97%A5%E6%9C%AC%E8%AA%9E%E3%81%AE%E6%96%87%E6%B3%95')).toBe('ja.wikipedia.org › 日本語の文法')
  expect(nameOf('https://en.wikipedia.org/wiki/Fish_(food)')).toBe('en.wikipedia.org › Fish (food)')
  expect(nameOf('https://example.com/inline-code')).toBe('example.com › inline-code')
  expect(nameOf('https://www.example.com/')).toBe('example.com')
  expect(nameOf('http://localhost:3000/api/users/?id=1')).toBe('localhost:3000 › users')
  expect(nameOf('https://example.com/docs/hooks#pre-tool-use')).toBe('example.com › hooks#pre-tool-use')
  expect(nameOf('https://user:secret@example.com/a')).toBe('example.com › a')
  expect(nameOf('https://example.com/%E6%97')).toBe('example.com › %E6%97')
})

test('一覧の名前は、[名前](URL) の名前があればそれを使う', () => {
  expect(linkName({ href: 'https://github.com/o/r/pull/12', label: '直す PR' })).toBe('直す PR')
  expect(linkName({ href: 'https://github.com/o/r/pull/12' })).toBe('o/r #12')
})

test('リンクの中の画像（バッジ）は、画像を名前付きで拾い、外のリンクは名前なしで拾う', () => {
  expect(extractLinks('[![build](https://img.example.com/b.svg)](https://example.com/repo)')).toEqual([
    { href: 'https://img.example.com/b.svg', label: 'build' },
    { href: 'https://example.com/repo' },
  ])
})

test('戻った台帳は、形の違うものと描けないリンクを外し、すべて合えばそのまま返す', () => {
  const ok = { links: [{ href: 'https://example.com/a', label: 'a' }], dropped: 3 }
  expect(checkLedger(ok)).toBe(ok)
  expect(checkLedger(undefined)).toEqual({ links: [] })
  expect(checkLedger({ links: 'x' })).toEqual({ links: [] })
  expect(
    checkLedger({
      links: [
        { href: 'https://example.com/a' },
        { href: `https://example.com/${'a'.repeat(2100)}` },
        { href: 'javascript:alert(1)' },
        { href: 'https://example.com/a b' },
        { href: 'https://example.com/{id}' },
        { href: 'https://example.com/b', label: 1 },
        'https://example.com/c',
      ],
      dropped: -1,
    }),
  ).toEqual({ links: [{ href: 'https://example.com/a' }] })
})
