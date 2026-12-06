export type Cache = {
  // 期限（$.clock.now() のミリ秒）。何もキャッシュされていなければ無い
  expiresAt?: number
  ttl: '5m' | '1h'
}

export type Usage = {
  percent: number | null
  tokens: number | null
  window: number
  rateLimits: { kind: string; percentUsed: number; resetsAt?: string }[]
  cache: Cache | null
}

export type Meta = {
  model: string
}

declare module 'claude-code' {
  interface PluginState {
    'status-band': { usage: Usage | null; meta: Meta | null }
  }
}
