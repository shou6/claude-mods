import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Cache, Meta, Usage } from '../types'

const usage = atom({ plugin: 'status-band', key: 'usage' } as const, null)
const meta = atom({ plugin: 'status-band', key: 'meta' } as const, null)

// 帯に出すレート制限。セッション（5 時間）と週間（7 日）だけ
const RATE_LABELS: Record<string, string> = { five_hour: '5h', seven_day: '7d' }

// ctx・5h・7d のバーはどれも同じ幅。1 マスが 20%
const CELLS = 5

// リセットまでの時間を描き直し、キャッシュの期限を見るため 1 秒ごとに動く
const TICK_MS = 1_000

const TTL_MS = { '5m': 5 * 60_000, '1h': 60 * 60_000 } as const

const TOAST_MS = 10_000

const level = (percent: number) => (percent < 60 ? 'success' : percent < 80 ? 'warning' : 'error')

// 20% に届くごとに 1 マス塗る。19% は 0 マス、20% は 1 マス
const filledCells = (percent: number) => Math.min(CELLS, Math.max(0, Math.floor((percent / 100) * CELLS)))

// claude-opus-5-5 を Opus 5.5 にする。形が違えばそのまま返す
const formatModel = (model: string) => {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|\[|$)/.exec(model)
  if (!m) return model

  const family = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1)

  return `${family} ${m[2]}${m[3] ? `.${m[3]}` : ''}`
}

// リセットまでの残り。1 時間未満は分、1 日未満は時間と分、それ以上は日
const formatReset = (resetsAt: string | undefined, now: number) => {
  const ms = resetsAt === undefined ? NaN : Date.parse(resetsAt) - now
  if (!(ms > 0)) return ''

  const minutes = Math.floor(ms / 60_000)
  if (minutes < 60) return ` ${minutes}m`
  if (minutes < 24 * 60) return ` ${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, '0')}m`

  return ` ${Math.floor(minutes / (24 * 60))}d`
}

// 84000 を 84k、1000000 を 1M にする
const formatTokens = (n: number) => {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(1))}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`

  return String(n)
}

// キャッシュの残りミリ秒。何もキャッシュされていなければ 0
const cacheLeft = (cache: Cache, now: number) => Math.max(0, (cache.expiresAt ?? now) - now)

// トーストを出すのは TTL の 1/12（1 時間なら 5 分）
const isUrgent = (cache: Cache, left: number) => left <= TTL_MS[cache.ttl] / 12

// トーストを出した期限。同じ期限には 1 回だけ出す
let warnedFor: number | undefined
let coldFor: number | undefined
// メインのループのターンが動いている間はトーストを出さない
let isWorking = false

async function checkCache($: EngineInterface) {
  const cache = (await read($, usage))?.cache
  const at = cache?.expiresAt
  if (!cache || at === undefined || isWorking) return

  const left = cacheLeft(cache, await $.clock.now())

  if (left === 0) {
    if (coldFor === at) return
    coldFor = at
    warnedFor = at
    $.ui.toast('プロンプトキャッシュが切れた。次の送信でコンテキストを全部送り直す', { timeoutMs: TOAST_MS })
  } else if (isUrgent(cache, left) && warnedFor !== at) {
    warnedFor = at
    $.ui.toast(`プロンプトキャッシュが残り ${Math.ceil(left / 60_000)} 分で切れる`, { timeoutMs: TOAST_MS })
  }
}

// モデル名を取り直す。取れなければ前の値を残す
async function refreshMeta($: EngineInterface) {
  try {
    const model = await $.session.model()
    await update($, meta, () => ({ model }))
  } catch {
    // 取得に失敗しても帯の残りは描く
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    $.clock.every(TICK_MS, async () => {
      $.ui.invalidate('ui.render')
      await checkCache($)
    })
    await refreshMeta($)

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const now: Usage = {
      percent: e.context.percent ?? null,
      tokens: e.context.tokens ?? null,
      window: e.context.window,
      rateLimits: e.rateLimits
        .filter(({ kind }) => kind in RATE_LABELS)
        .map(({ kind, percentUsed, resetsAt }) => ({ kind, percentUsed, resetsAt })),
      cache: e.promptCache ? { expiresAt: e.promptCache.expiresAt, ttl: e.promptCache.ttl } : null,
    }
    await update($, usage, () => now)

    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) isWorking = true

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    // サブエージェントのターンでは取り直さない
    if (e.agentId === undefined) {
      isWorking = false
      await refreshMeta($)
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // ほかの Mod と Claude Code が帯に描くものは、自分の行の下に残す
    const rest = await next(e)
    const now = await read($, usage)

    if (e.props.hasSurvey || now === null) return rest

    const info = await read($, meta)
    const clock = await $.clock.now()
    const { Box, Text } = $.ui.resolve(e)

    // 1 行を Text の並びで持つ。幅は文字数で数える
    type Piece = { text: string; color?: string; dimColor?: boolean; bold?: boolean }
    const width = (line: Piece[]) => line.reduce((n, piece) => n + piece.text.length, 0)

    const bar = (percent: number | null): Piece[] => {
      const filled = percent === null ? 0 : filledCells(percent)
      const pieces: Piece[] = []
      if (percent !== null && filled > 0) pieces.push({ text: '▰'.repeat(filled), color: level(percent) })
      if (filled < CELLS) pieces.push({ text: '▱'.repeat(CELLS - filled), dimColor: true })

      return pieces
    }

    // 左側：モデル名と ctx のトークン数、%、バー
    const left: Piece[] = []
    if (info !== null) left.push({ text: formatModel(info.model), bold: true }, { text: ' │ ', dimColor: true })
    const tokens = now.tokens ?? null
    const amount = tokens === null || !now.window ? '' : `${formatTokens(tokens)}/${formatTokens(now.window)} `
    left.push({ text: 'ctx ', dimColor: true }, { text: `${amount}${now.percent ?? '--'}% ` }, ...bar(now.percent))

    // 右側：5h、7d
    const right: Piece[] = []
    now.rateLimits.forEach((one, i) => {
      if (i > 0) right.push({ text: '   ' })
      right.push(
        { text: `${RATE_LABELS[one.kind]!} `, dimColor: true },
        ...bar(one.percentUsed),
        { text: ` ${one.percentUsed}%${formatReset(one.resetsAt, clock)}` },
      )
    })

    // 幅に収まれば 1 行にまとめ、収まらなければ 2 行に分ける
    const lines: Piece[][] =
      right.length === 0
        ? [left]
        : width(left) + 3 + width(right) <= e.props.bodyColumns
          ? [[...left, { text: ' │ ', dimColor: true }, ...right]]
          : [left, right]

    return (
      <Box flexDirection="column">
        {lines.map((line, i) => (
          <Box key={`row${i + 1}`}>
            {line.map(({ text, ...style }) => (
              <Text {...style}>{text}</Text>
            ))}
          </Box>
        ))}
        {rest}
      </Box>
    )
  })
}
