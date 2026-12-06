# claude-mods

Claude Code の Mod 集。1 つのリポジトリを marketplace（`shou6-mods`）として、複数の Mod を配布する。

## Mod

| Mod | 内容 |
| --- | --- |
| [status-band](./status-band) | プロンプト上の帯に、モデル名とセッション・週間の使用率、コンテキストの使用率とプロンプトキャッシュの残り時間を 2 行で表示する |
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
- 表示はターミナルの `claude` と Desktop アプリの Code タブだけで出る。VS Code 拡張のチャット欄には出ない

## status-band の表示

```text
Opus 5.5 │ 5h ■■□□□□□□ 23.5% 2h14m   7d ■■■■■□□□ 61% 4d
ctx ■■■□□□□□ 42% 84k/200k   cache 47:05 left
```

- 1 行目：モデル名、セッション（5h）と週間（7d）の使用率、リセットまでの時間
- 2 行目：コンテキストの使用率とトークン数、プロンプトキャッシュが切れるまでの時間
- バーは記号を使わず、空白に背景色を塗って描く。上の例の `■` `□` は見た目の目安
- 使用率は 60% 以上で黄、80% 以上で赤になる
- キャッシュの残りは、TTL の 1/4 以下で黄、1/12 以下（TTL が 1 時間なら 5 分）で赤になる。切れると `cache cold` と出る
- キャッシュが切れる 5 分前（TTL の 1/12）と、切れたときにトーストで知らせる。ターンの実行中は出さない

## ライセンス

MIT
