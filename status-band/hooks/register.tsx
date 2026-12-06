import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Cache, Meta, Usage } from '../types'

const usage = atom({ plugin: 'status-band', key: 'usage' } as const, null)
const meta = atom({ plugin: 'status-band', key: 'meta' } as const, null)

// 帯に出すレート制限。セッション（5 時間）と週間（7 日）だけ
const RATE_LABELS: Record<string, string> = { five_hour: '5h', seven_day: '7d' }

// ctx・5h・7d のバーはどれも同じ幅
const CELLS = 8

// キャッシュの残り時間を秒で出すため、1 秒ごとに描き直す
const TICK_MS = 1_000

const TTL_MS = { '5m': 5 * 60_000, '1h': 60 * 60_000 } as const

const TOAST_MS = 10_000

const level = (percent: number) => (percent < 60 ? 'success' : percent < 80 ? 'warning' : 'error')

const filledCells = (percent: number) => Math.min(CELLS, Math.max(0, Math.round((percent / 100) * CELLS)))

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

// 赤にしてトーストを出すのは TTL の 1/12（1 時間なら 5 分）、黄は 1/4
const isUrgent = (cache: Cache, left: number) => left <= TTL_MS[cache.ttl] / 12
const isLow = (cache: Cache, left: number) => left <= TTL_MS[cache.ttl] / 4

const formatLeft = (ms: number) => {
  const seconds = Math.ceil(ms / 1_000)

  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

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

    // ラベル、バー、数値をひとまとまりにする。バーは文字を使わず、空白に背景色を塗る
    const gauge = (label: string, percent: number | null, tail: string) => {
      const filled = percent === null ? 0 : filledCells(percent)

      return (
        <Box>
          <Text dimColor>{`${label} `}</Text>
          {percent !== null && filled > 0 && (
            <Box key={`${label}-fill`} backgroundColor={level(percent)}>
              <Text>{' '.repeat(filled)}</Text>
            </Box>
          )}
          {filled < CELLS && (
            <Box key={`${label}-rest`} backgroundColor="inactive">
              <Text>{' '.repeat(CELLS - filled)}</Text>
            </Box>
          )}
          <Text>{` ${percent ?? '--'}%${tail}`}</Text>
        </Box>
      )
    }

    const tokens = now.tokens ?? null
    const ctxTail = tokens === null || !now.window ? '' : ` ${formatTokens(tokens)}/${formatTokens(now.window)}`

    const cacheText = (cache: Cache) => {
      const left = cacheLeft(cache, clock)
      if (left === 0) return <Text dimColor>cache cold</Text>

      const color = isUrgent(cache, left) ? 'error' : isLow(cache, left) ? 'warning' : 'success'

      return <Text color={color}>{`cache ${formatLeft(left)} left`}</Text>
    }

    return (
      <Box flexDirection="column">
        <Box key="row1">
          {info !== null && <Text bold>{formatModel(info.model)}</Text>}
          {info !== null && now.rateLimits.length > 0 && <Text dimColor> │ </Text>}
          <Box columnGap={3}>
            {now.rateLimits.map(one =>
              gauge(RATE_LABELS[one.kind]!, one.percentUsed, formatReset(one.resetsAt, clock)),
            )}
          </Box>
        </Box>
        <Box key="row2" columnGap={3}>
          {gauge('ctx', now.percent, ctxTail)}
          {now.cache && cacheText(now.cache)}
        </Box>
        {rest}
      </Box>
    )
  })
}
