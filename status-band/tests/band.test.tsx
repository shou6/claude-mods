import type { On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// 2026-10-07 12:00 UTC
const NOW = Date.parse('2026-10-07T12:00:00Z')

const MIN = 60_000

type Engine = { model?: () => string; compactAt?: number; isAutoCompactEnabled?: boolean }

// プラグインの下でエンジンの代わりに答える。帯の描画は ENGINE という Text を返す
const engine = (
  on: On,
  { model = () => 'claude-opus-5-5', compactAt = 160000, isAutoCompactEnabled = true }: Engine = {},
) => {
  const clock = mock.clock(on, { now: NOW })
  const toasts: string[] = []
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  // $ の呼び出しの代役は { value } で答える
  on('session.model', () => ({ value: model() }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {
        window: 200000,
        breakdown: { autoCompactThreshold: compactAt, isAutoCompactEnabled } as never,
      },
      rateLimits: [],
    },
  }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('tool.call', () => ({ result: {} }) as never)
  on('ui.toast', (_$, e) => {
    toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>ENGINE</Text>
  })

  return { clock, toasts }
}

const BAND = {
  plugin: 'status-band',
  surface: 'terminal',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const LIMITS = [
  { kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-10-07T14:14:00Z' },
  { kind: 'seven_day', percentUsed: 61, resetsAt: '2026-10-11T12:00:00Z' },
]

type Cache = { isWarm: boolean; expiresAt?: number; ttl: '5m' | '1h' }

const measure = (
  percent = 42,
  rateLimits: { kind: string; percentUsed: number; resetsAt?: string }[] = LIMITS,
  { window = 200000, promptCache }: { window?: number; promptCache?: Cache } = {},
) => ({
  context: { window, tokens: (percent * window) / 100, percent },
  rateLimits,
  cost: { usd: 1.234 },
  ...(promptCache && { promptCache }),
  changed: ['context', 'rateLimits', 'cost', 'promptCache'] as ('context' | 'rateLimits' | 'cost' | 'promptCache')[],
})

// TTL 1 時間のキャッシュで、今から ms 後に切れるもの。時計を進める量を減らしてテストを速くする
const warm = (ms: number): Cache => ({ isWarm: true, expiresAt: NOW + ms, ttl: '1h' })
const WARM = warm(60 * MIN)

const COMPLETE = {
  answer: '',
  isAborted: false,
  turnId: 't1',
  reason: 'answer',
  durationMs: 1000,
} as const

// 部分一致を避けるため、文字列は完全一致の正規表現にして探す
const exact = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)

const START = { cwd: '.', surface: 'terminal', isInteractive: true } as const

test('1 行目にモデル名を表示する', async ($, on) => {
  engine(on)
  await $.session.start(START)
  await $.session.measure(measure())
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: exact('Opus 5.5') })).toBeDefined()
  expect((await ui.find({ key: 'row1' }))?.text).toMatch(/Opus 5\.5/)
})

test('ターンが終わるとモデル名を取り直す', async ($, on) => {
  let model = 'claude-opus-5-5'
  engine(on, { model: () => model })
  await $.session.start(START)
  await $.session.measure(measure())
  model = 'claude-fable-5-1'
  await $.turn.complete(COMPLETE)
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: exact('Fable 5.1') })).toBeDefined()
})

const ROW1 = 'Opus 5.5 │ 5h ▰▰▱▱▱▱▱▱ 23.5% 2h14m   7d ▰▰▰▰▰▱▱▱ 61% 4d'
const ROW2 = 'cache 60:00 left · ctx 84k/200k 42% ▰▰▰▱▱▱▱▱'
const ONE_LINE = `${ROW1} │ ${ROW2}`

const at = (bodyColumns: number) => ({ ...BAND, props: { ...BAND.props, bodyColumns } })

test('幅が足りれば 1 行にまとめる', async ($, on) => {
  engine(on)
  await $.session.start(START)
  await $.session.measure(measure(42, LIMITS, { promptCache: WARM }))
  const ui = await $.ui.mount(at(ONE_LINE.length))

  expect((await ui.find({ key: 'row1' }))?.text).toBe(ONE_LINE)
  expect(await ui.find({ key: 'row2' })).toBeUndefined()
})

test('幅が足りなければ、1 行目にモデル名・5h・7d、2 行目に cache と ctx を出す', async ($, on) => {
  engine(on)
  await $.session.start(START)
  await $.session.measure(measure(42, LIMITS, { promptCache: WARM }))
  const ui = await $.ui.mount(at(ONE_LINE.length - 1))

  expect((await ui.find({ key: 'row1' }))?.text).toBe(ROW1)
  expect((await ui.find({ key: 'row2' }))?.text).toBe(ROW2)
})

test('ctx をトークン数、%、8 マスのバーの順で表示する', async ($, on) => {
  engine(on)
  await $.session.measure(measure(42, []))
  const ui = await $.ui.mount(BAND)

  expect((await ui.find({ key: 'row1' }))?.text).toBe('ctx 84k/200k 42% ▰▰▰▱▱▱▱▱')
  expect((await ui.find({ type: 'Text', text: exact('▰▰▰') }))?.props.color).toBe('success')
  expect((await ui.find({ type: 'Text', text: exact('▱▱▱▱▱') }))?.props.dimColor).toBe(true)
  expect(await ui.find({ type: 'Text', text: /[■□█░]/ })).toBeUndefined()
})

test('100 万トークンの窓は 1M と表示する', async ($, on) => {
  engine(on)
  await $.session.measure(measure(5, [], { window: 1_000_000 }))
  const ui = await $.ui.mount(BAND)

  expect((await ui.find({ key: 'row1' }))?.text).toBe('ctx 50k/1M 5% ▱▱▱▱▱▱▱▱')
})

test('5h と 7d を 8 マスのバーと % とリセットまでの時間で表示する', async ($, on) => {
  engine(on)
  await $.session.measure(measure())
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: exact('5h ') })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: exact('▰▰') }))?.props.color).toBe('success')
  expect(await ui.find({ type: 'Text', text: exact('▱▱▱▱▱▱') })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: exact(' 23.5% 2h14m') })).toBeDefined()

  expect(await ui.find({ type: 'Text', text: exact('7d ') })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: exact('▰▰▰▰▰') }))?.props.color).toBe('warning')
  expect(await ui.find({ type: 'Text', text: exact('▱▱▱') })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: exact(' 61% 4d') })).toBeDefined()
})

test('1 時間を切ると分だけで表示する', async ($, on) => {
  engine(on)
  await $.session.measure(
    measure(42, [{ kind: 'five_hour', percentUsed: 90, resetsAt: '2026-10-07T12:30:00Z' }]),
  )
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: exact(' 90% 30m') })).toBeDefined()
})

test('時間がたつとリセットまでの時間を描き直す', async ($, on) => {
  const { clock } = engine(on)
  await $.session.start(START)
  await $.session.measure(measure())
  const ui = await $.ui.mount(BAND)
  await clock.advance(MIN)

  expect(await ui.find({ type: 'Text', text: exact(' 23.5% 2h13m') })).toBeDefined()
})

test('使用率 60% 以上で黄、80% 以上で赤にする', async ($, on) => {
  engine(on)
  await $.session.measure(measure(65, []))
  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /^▰+$/ }))?.props.color).toBe('warning')

  await $.session.measure(measure(85, []))
  expect((await ui.find({ type: 'Text', text: /^▰+$/ }))?.props.color).toBe('error')
})

test('キャッシュの残り時間を ctx の前に出す', async ($, on) => {
  engine(on)
  await $.session.measure(measure(42, [], { promptCache: WARM }))
  const ui = await $.ui.mount(BAND)

  const cache = await ui.find({ type: 'Text', text: exact('cache 60:00 left') })
  expect(cache).toBeDefined()
  expect(cache?.props.color).toBe('success')
  expect((await ui.find({ key: 'row1' }))?.text).toBe('cache 60:00 left · ctx 84k/200k 42% ▰▰▰▱▱▱▱▱')
})

test('キャッシュの残り時間は 1 秒ごとに減る', async ($, on) => {
  const { clock } = engine(on)
  await $.session.start(START)
  await $.session.measure(measure(42, [], { promptCache: warm(47 * MIN + 10_000) }))
  const ui = await $.ui.mount(BAND)
  await clock.advance(5_000)

  expect(await ui.find({ type: 'Text', text: exact('cache 47:05 left') })).toBeDefined()
})

test('残りが TTL の 1/4 以下で黄、1/12 以下で赤にする', async ($, on) => {
  const { clock } = engine(on)
  await $.session.start(START)
  await $.session.measure(measure(42, [], { promptCache: warm(16 * MIN) }))
  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /^cache / }))?.props.color).toBe('success')

  await clock.advance(1 * MIN)
  expect((await ui.find({ type: 'Text', text: /^cache / }))?.props.color).toBe('warning')

  await $.session.measure(measure(42, [], { promptCache: warm(5 * MIN) }))
  expect((await ui.find({ type: 'Text', text: /^cache / }))?.props.color).toBe('error')
})

test('期限を過ぎると cache cold と表示する', async ($, on) => {
  const { clock } = engine(on)
  await $.session.start(START)
  await $.session.measure(measure(42, [], { promptCache: warm(1 * MIN) }))
  const ui = await $.ui.mount(BAND)
  await clock.advance(1 * MIN)

  const cold = await ui.find({ type: 'Text', text: exact('cache cold') })
  expect(cold).toBeDefined()
  expect(cold?.props.dimColor).toBe(true)
})

test('キャッシュの情報が無ければ cache を出さない', async ($, on) => {
  engine(on)
  await $.session.measure(measure())
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: /^cache/ })).toBeUndefined()
})

test('期限が延びると残り時間を取り直す', async ($, on) => {
  const { clock } = engine(on)
  await $.session.start(START)
  await $.session.measure(measure(42, [], { promptCache: WARM }))
  const ui = await $.ui.mount(BAND)
  await clock.advance(10_000)
  await $.session.measure(measure(42, [], { promptCache: warm(60 * MIN + 10_000) }))

  expect(await ui.find({ type: 'Text', text: exact('cache 60:00 left') })).toBeDefined()
})

test('期限の 5 分前に 1 回だけトーストを出す', async ($, on) => {
  const { clock, toasts } = engine(on)
  await $.session.start(START)
  await $.session.measure(measure(42, [], { promptCache: warm(5 * MIN + 5_000) }))

  await clock.advance(4_000)
  expect(toasts).toHaveLength(0)

  await clock.advance(1_000)
  expect(toasts).toHaveLength(1)
  expect(toasts[0]).toMatch(/5/)

  await clock.advance(10_000)
  expect(toasts).toHaveLength(1)
})

test('期限が切れたら 1 回だけトーストを出す', async ($, on) => {
  const { clock, toasts } = engine(on)
  await $.session.start(START)
  await $.session.measure(measure(42, [], { promptCache: warm(5_000) }))

  // 5 分前のトーストは最初の描き直しで出る
  await clock.advance(1_000)
  expect(toasts).toHaveLength(1)

  await clock.advance(4_000)
  expect(toasts).toHaveLength(2)
  expect(toasts[1]).not.toBe(toasts[0])

  await clock.advance(10_000)
  expect(toasts).toHaveLength(2)
})

test('ターンの実行中はトーストを出さない', async ($, on) => {
  const { clock, toasts } = engine(on)
  await $.session.start(START)
  await $.session.measure(measure(42, [], { promptCache: warm(5_000) }))
  await $.turn.start({ text: 'x', turnId: 't1' })
  await clock.advance(10_000)

  expect(toasts).toHaveLength(0)
})

test('自動 compact までの残りは表示しない', async ($, on) => {
  engine(on, { compactAt: 160000 })
  await $.session.start(START)
  await $.session.measure(measure(42))
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: /compact/ })).toBeUndefined()
})

test('費用は表示しない', async ($, on) => {
  engine(on)
  await $.session.measure(measure())
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: /\$/ })).toBeUndefined()
})

test('5h と 7d 以外の制限は表示しない', async ($, on) => {
  engine(on)
  await $.session.measure(measure(42, [...LIMITS, { kind: 'spend_limit', percentUsed: 10 }]))
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: /spend/ })).toBeUndefined()
})

test('直前ターンの要約は表示しない', async ($, on) => {
  engine(on)
  await $.session.measure(measure())
  await $.turn.start({ text: 'x', turnId: 't1' })
  await $.tool.call({ tool: 'Write', file_path: 'b.ts', content: '' })
  await $.turn.complete({ ...COMPLETE, durationMs: 34000 })

  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Text', text: /前ターン/ })).toBeUndefined()
})

test('ほかの Mod の帯を消さずに並べる', async ($, on) => {
  engine(on)
  await $.session.measure(measure())
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: exact('ctx ') })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: exact('ENGINE') })).toBeDefined()
})

test('使用量が無ければ自分の行を出さない', async ($, on) => {
  engine(on)
  const ui = await $.ui.mount(BAND)

  expect(await ui.find({ type: 'Text', text: exact('ctx ') })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: exact('ENGINE') })).toBeDefined()
})

test('サーベイ表示中は帯を譲る', async ($, on) => {
  engine(on)
  await $.session.measure(measure())
  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true } })

  expect(await ui.find({ type: 'Text', text: exact('ctx ') })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: exact('ENGINE') })).toBeDefined()
})
