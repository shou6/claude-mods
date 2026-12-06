# claude-mods

Claude Code の Mod 集。1 つのリポジトリを marketplace（`shou6-mods`）として、複数の Mod を配布する。

## Mod

| Mod | 内容 |
| --- | --- |
| [status-band](./status-band) | プロンプト上の帯に、モデル名とセッション・週間の使用率、プロンプトキャッシュの残り時間とコンテキストの使用率を、幅に応じて 1 行か 2 行で表示する |
| [mermaid-view](./mermaid-view) | 返答の mermaid のブロックを、ターミナルの中で色付きの罫線の図として描く |
| [compact-tools](./compact-tools) | ターミナルでシェルの出力を 1 行に畳み、/compact-tools で全出力表示と切り替える |

## 導入

Claude Code のターミナルで、入れたい Mod ごとに次を実行する。

```text
/plugin install status-band --marketplace shou6/claude-mods
/plugin install mermaid-view --marketplace shou6/claude-mods
/plugin install compact-tools --marketplace shou6/claude-mods
```

marketplace の追加を聞かれたら `y` を押し、スコープを選ぶ。

## 前提

- Claude Code v2.1.287 以降

## status-band の表示

幅が足りれば 1 行にまとめる。

```text
Opus 5.5 │ 5h ▰▰▱▱▱▱▱▱ 23.5% 2h14m   7d ▰▰▰▰▰▱▱▱ 61% 4d │ cache 47:05 left · ctx 84k/200k 42% ▰▰▰▱▱▱▱▱
```

足りなければ 2 行に分ける。

```text
Opus 5.5 │ 5h ▰▰▱▱▱▱▱▱ 23.5% 2h14m   7d ▰▰▰▰▰▱▱▱ 61% 4d
cache 47:05 left · ctx 84k/200k 42% ▰▰▰▱▱▱▱▱
```

- モデル名、セッション（5h）と週間（7d）の使用率、リセットまでの時間
- プロンプトキャッシュが切れるまでの時間、コンテキストのトークン数と使用率
- 使用率は 60% 以上で黄、80% 以上で赤になる
- キャッシュの残りは、TTL の 1/4 以下で黄、1/12 以下（TTL が 1 時間なら 5 分）で赤になる。切れると `cache cold` と出る
- キャッシュが切れる 5 分前（TTL の 1/12）と、切れたときにトーストで知らせる。ターンの実行中は出さない
- バーは `▰` `▱` で描く。端末のフォントにこの記号がないと、別のフォントで代わりに描かれてバーがズレる
  - 例：Windows Terminal の Ubuntu（WSL）プロファイルは、既定で専用のフォントを使うためズレる
  - 対処：プロファイルのフォントを Cascadia Mono など、この記号を持つフォントに変える

## ライセンス

MIT
