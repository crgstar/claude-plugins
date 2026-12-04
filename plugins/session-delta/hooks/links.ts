import type { LinkEntry, LinkLedger } from '../types'

type RowLike = { role: 'user' | 'assistant'; text: string }

// Link の href は、パーセントエンコードした長さで 2048 文字まで。超えるリンクが 1 つでもあるとペイン全体が描けないので拾わない。
const HREF_MAX = 2048
const LABEL_MAX = 80
// 台帳は lasts: 'transcript' の 1 値に入れ、その値の上限は 100,000 文字。超えると保存できないので 90,000 文字に抑える。
export const LEDGER_MAX_CHARS = 90_000
export const LINKS_PAGE_SIZE = 20

const DEST = String.raw`[^\s<>()\p{Cc}\p{Cf}]`
const URL_CHAR = String.raw`[-A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%]`
// 地の文の URL は ASCII の URL 用の文字だけにする。日本語の文は URL の直後に空白なしで続くため。
// { と } も URL の続きとして読み、含むものは listable で外す。{ で止めると、{id} の手前で切れた URL を拾う。
const BARE_CHAR = String.raw`[-A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%{}]`
const LINK = new RegExp(
  [
    // 名前に [ を許すと、[![バッジ](画像)](リンク先) で外の [ から画像の URL までを 1 つのリンクと読み、名前が「![バッジ」になる
    String.raw`!?\[(?<label>[^\[\]\n]*)\]\(\s*<?(?<md>https?://${DEST}+(?:\(${DEST}*\)${DEST}*)*)>?(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)`,
    String.raw`<(?<auto>https?://[^\s<>\p{Cc}\p{Cf}]+)>`,
    String.raw`(?<bare>https?://${BARE_CHAR}+)`,
  ].join('|'),
  'giu',
)

const TRAILING = /[.,;:!?'*]+$/
const HAS_HOST = /^https?:\/\/[^\s/?#]/i

const count = (text: string, ch: string) => text.split(ch).length - 1
const IS_URL_CHAR = new RegExp(`^${URL_CHAR}$`)

/** パーセントエンコードしたあとの長さ。URL に使える ASCII 以外の文字は、UTF-8 の 1 バイトごとに %XX の 3 文字になる。 */
export function encodedLength(href: string): number {
  let n = 0
  for (const ch of href) {
    const cp = ch.codePointAt(0)!
    n += cp < 0x80 ? (IS_URL_CHAR.test(ch) ? 1 : 3) : cp < 0x800 ? 6 : cp < 0x10000 ? 9 : 12
  }
  return n
}

/** 対になる { の無い最初の } の手前で切る。\href{URL}{名前} の }{名前} を URL に含めない。 */
function cutBrace(url: string): string {
  let depth = 0
  for (let i = 0; i < url.length; i++) {
    if (url[i] === '{') depth++
    else if (url[i] === '}' && depth-- === 0) return url.slice(0, i)
  }
  return url
}

/** 地の文の URL の末尾から、文の句読点と、対になる開き括弧の無い閉じ括弧を外す。 */
export function trimBare(url: string): string {
  let u = cutBrace(url).replace(TRAILING, '')
  for (;;) {
    const last = u.at(-1)
    const open = last === ')' ? '(' : last === ']' ? '[' : null
    if (open === null || count(u, open) >= count(u, last!)) return u
    u = u.slice(0, -1).replace(TRAILING, '')
  }
}

/** 見えない文字と改行を空白にし、LABEL_MAX 文字を超えたら末尾を … で切る。 */
function tidy(raw: string): string {
  const chars = [...raw.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()]
  return chars.length <= LABEL_MAX ? chars.join('') : `${chars.slice(0, LABEL_MAX - 1).join('')}…`
}

function cleanLabel(raw: string, href: string): string | undefined {
  const text = tidy(raw.replace(/`/g, ''))
  return text === '' || text === href ? undefined : text
}

const URL_PARTS = /^https?:\/\/(?:[^/?#@]*@)?([^/?#]+)([^?#]*)(?:\?[^#]*)?(?:#(.*))?$/i

const decode = (text: string) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

// tree と blob の次のブランチ名は / を含みうるので、URL からは終わりが決まらない。
// 省くのは、/ を含まないと見てよい名前と SHA のときだけ。
const WHOLE_REF = /^(?:main|master|develop|HEAD|[0-9a-f]{7,40})$/

function githubName(segments: readonly string[]): string {
  const [owner, repo, kind, ...rest] = segments
  if (owner === undefined) return 'github.com'
  if (repo === undefined) return owner
  const name = `${owner}/${repo}`
  if (kind === undefined) return name
  if ((kind === 'pull' || kind === 'issues') && /^\d+$/.test(rest[0] ?? '')) return `${name} #${rest[0]}`
  if (kind === 'commit' && rest[0] !== undefined) return `${name} @ ${rest[0].slice(0, 7)}`
  if (kind === 'tree' || kind === 'blob') {
    if (rest.length > 1 && WHOLE_REF.test(rest[0]!)) return `${name} › ${rest.slice(1).join('/')}`
    if (rest.length > 0) return `${name} › ${rest.join('/')}`
  }
  return `${name} › ${[kind, ...rest].join('/')}`
}

/** URL の形から作る名前。GitHub はリポジトリと PR・Issue の番号など、それ以外は「ホスト › パスの最後の部分」。 */
export function nameOf(href: string): string {
  const m = URL_PARTS.exec(href)
  if (m === null) return tidy(href)
  const host = m[1]!.toLowerCase().replace(/^www\./, '')
  const segments = m[2]!.split('/').filter(s => s !== '').map(decode)
  if (host === 'github.com') return tidy(githubName(segments))
  const last = segments.at(-1)
  const page = last === undefined ? undefined : /(^|\.)wikipedia\.org$/.test(host) ? last.replace(/_/g, ' ') : last
  const fragment = m[3] === undefined || m[3] === '' ? '' : `#${decode(m[3])}`
  return tidy(page === undefined ? `${host}${fragment}` : `${host} › ${page}${fragment}`)
}

/** 一覧に出す名前。[名前](URL) の名前があればそれ、無ければ URL の形から作る。 */
export const linkName = (link: LinkEntry): string => link.label ?? nameOf(link.href)

/** 一覧に載せてよい href か。{ と } を含むものは {id} のような URI テンプレートで、URL ではない。 */
const listable = (href: string): boolean =>
  HAS_HOST.test(href) && !/[\s{}\p{Cc}\p{Cf}]/u.test(href) && encodedLength(href) <= HREF_MAX

/** http / https のリンクを出てきた順に返す。重複は除かず、同じリンクもそのたびに返す。 */
export function extractLinks(text: string): LinkEntry[] {
  const found: LinkEntry[] = []
  for (const m of text.matchAll(LINK)) {
    const g = m.groups!
    const href = g.md ?? g.auto ?? trimBare(g.bare!)
    if (!listable(href)) continue
    const label = g.md === undefined ? undefined : cleanLabel(g.label!, href)
    found.push(label === undefined ? { href } : { href, label })
  }
  return found
}

/**
 * Claude の返答（role が assistant の行）に出てきたリンクのうち台帳に無いものを末尾に足し、保存上限を超える分は古い順に外す。
 * 台帳にあるリンクの位置は動かさず、label が無いものには後から出てきた label を付ける。
 * 何も変わらなければ、受け取った台帳をそのまま返す。
 */
export function mergeLinks(ledger: LinkLedger, rows: readonly RowLike[]): LinkLedger {
  let links: LinkEntry[] | null = null
  const at = new Map(ledger.links.map((l, i) => [l.href, i]))
  for (const row of rows) {
    if (row.role !== 'assistant') continue
    for (const link of extractLinks(row.text)) {
      const i = at.get(link.href)
      if (i === undefined) {
        links ??= [...ledger.links]
        at.set(link.href, links.length)
        links.push(link)
      } else if (link.label !== undefined && (links ?? ledger.links)[i]!.label === undefined) {
        links ??= [...ledger.links]
        links[i] = link
      }
    }
  }
  return links === null ? ledger : fitLedger({ ...ledger, links })
}

const isEntry = (v: unknown): v is LinkEntry => {
  if (typeof v !== 'object' || v === null) return false
  const { href, label } = v as { href?: unknown; label?: unknown }
  return (
    typeof href === 'string' && listable(href) && (label === undefined || typeof label === 'string')
  )
}

/**
 * 会話の記録から戻った台帳は、記録を書き換えれば変えられるので、形と、一覧に載せてよいリンクかを確かめ、合わないものは外す。
 * 描けないリンクが 1 つでもあるとペイン全体が描けない。すべて合えば、受け取った台帳をそのまま返す。
 */
export function checkLedger(value: unknown): LinkLedger {
  if (typeof value !== 'object' || value === null) return { links: [] }
  const { links, dropped } = value as { links?: unknown; dropped?: unknown }
  if (!Array.isArray(links)) return { links: [] }
  const kept = links.filter(isEntry)
  const count = typeof dropped === 'number' && Number.isSafeInteger(dropped) && dropped > 0 ? dropped : undefined
  if (kept.length === links.length && count === dropped) return value as LinkLedger
  return count === undefined ? { links: kept } : { links: kept, dropped: count }
}

/** 台帳が max 文字（JSON）を超えるなら、古いリンクから外し、外した数を dropped に足す。 */
export function fitLedger(ledger: LinkLedger, max = LEDGER_MAX_CHARS): LinkLedger {
  let size = JSON.stringify(ledger).length
  if (size <= max) return ledger
  let cut = 0
  // 外したあとに加わる dropped の項目（キー名と桁数）の分として 20 文字見ておく
  while (size + 20 > max && cut < ledger.links.length) {
    size -= JSON.stringify(ledger.links[cut]).length + 1
    cut++
  }
  return { ...ledger, links: ledger.links.slice(cut), dropped: (ledger.dropped ?? 0) + cut }
}

/** page 0 が最新の LINKS_PAGE_SIZE 件。返すのは台帳の添字の範囲 [start, end) で、ページの中は古い順。 */
export function linkPage(total: number, page: number): { page: number; pages: number; start: number; end: number } {
  const pages = Math.max(1, Math.ceil(total / LINKS_PAGE_SIZE))
  const p = Math.min(Math.max(0, page), pages - 1)
  const end = total - p * LINKS_PAGE_SIZE
  return { page: p, pages, start: Math.max(0, end - LINKS_PAGE_SIZE), end }
}
