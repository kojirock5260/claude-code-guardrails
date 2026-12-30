# claude-code-guardrails

Claude Code が、うっかりや誘導で危険な操作をするのを止める。plugin の hook 6つと、sandbox・permissions の推奨設定からなる。

※ このハーネスは、Claude Code の危険な操作を完璧に防げるものではありません。

## 何をどこで止めるか

| 止めたいこと | 止める仕組み |
|---|---|
| 秘密ファイルの読み取り、外部への送信、プロジェクトの外への書き込み | [推奨設定](#2-推奨設定を入れる)（sandbox と permissions） |
| `git push --force`、`gh` での削除、`curl … \| sh` | [forbidden-commands](docs/forbidden-commands.md) hook |
| 秘密を含む変更の commit | [commit-secret-check](docs/commit-secret-check.md) hook |
| 秘密を含むコミットの push | [push-secret-check](docs/push-secret-check.md) hook |
| プロンプトに貼った API キーやトークン | [prompt-check](docs/prompt-check.md) hook |
| Bash の出力に出た API キーやトークン（環境変数の資格情報など） | [output-secret-mask](docs/output-secret-mask.md) hook（伏せてから Claude に渡す） |
| それ以外の、読むだけでないコマンド | Claude Code 本体の auto モードの審査（推奨設定は、審査なしで通すコマンドを足さず、審査をしない bypassPermissions モードに入れなくする） |

6つめの hook の [session-context](docs/session-context.md) は、何が止まるかをセッションの開始時とサブエージェントの起動時に Claude に伝える。

## 使い方

### 1. plugin を入れる

- Claude Code v2.1.324 以降
- Node.js 24 以上
- git 2.36 以上
- [gitleaks](https://github.com/gitleaks/gitleaks) 8.21.3 以上

```
/plugin marketplace add kojirock5260/claude-code-guardrails
/plugin install claude-code-guardrails@kojirock5260
```

hook は TypeScript のまま node が実行する（ビルドも、実行時の依存パッケージも無い）。node が無い・古いと、forbidden-commands が Bash をすべて止める。gitleaks が無いと、commit-secret-check と push-secret-check が `git commit` と `git push` を止める。

### 2. 推奨設定を入れる

plugin からは sandbox と permissions を設定できないので、同梱のスクリプトで自分の `settings.json` に足す。

```bash
git clone https://github.com/kojirock5260/claude-code-guardrails.git
cd claude-code-guardrails
node src/setup-settings.ts ~/.claude           # 変わる内容を表示するだけ
node src/setup-settings.ts ~/.claude --apply   # バックアップを取って書き込む
```

既存の設定は書き換えない。無いものだけを足し、推奨と違う値は残して知らせる。

plugin を更新しても `settings.json` は変わらない。推奨設定が増えたときは、セッションの開始時に画面で知らせるので、同じスクリプトをもう一度実行する。

| 設定 | 働き |
|---|---|
| `permissions.deny` | 秘密ファイル（`.env`・鍵・証明書・`credentials` など）の読み書きを拒否する |
| `permissions.ask` | `CLAUDE.md` と skills を書き換える前に確認を出す（auto モードでも出る） |
| `permissions.disableBypassPermissionsMode: "disable"` | 確認も審査もしない bypassPermissions モードに入れなくする |
| `sandbox.enabled: true` | Bash のファイルとネットワークへのアクセスを OS のレベルで絞る |
| `sandbox.allowUnsandboxedCommands: false` | 失敗したコマンドを sandbox の外でやり直させない |
| `sandbox.excludedCommands` | sandbox の中では動かない git の通信・`gh`・`docker`・`mmdc` を外で動かす |
| `sandbox.filesystem.allowRead` | commit の署名のため、gpg の設定と公開鍵を読めるようにする |
| `sandbox.network.allowUnixSockets` | commit の署名のため、gpg のソケットを許す |

設定の理由は [docs/recommended-settings.md](docs/recommended-settings.md)。

## 設計方針

- **知らないコマンドは審査に任せる**: 審査なしで通すコマンド（`permissions.allow`）は足さない。読むだけでないコマンドは、Claude Code 本体の auto モードの審査が判定する
- **hook は後ろ盾**: 確実に止める役は sandbox と permissions に任せ、hook は審査が通したときにも残る歯止めにする
- **hook に緩める設定を付けない**: ブロック対象を設定で除外する口を持たない。秘密の検査の誤検知は、リポジトリの gitleaks の除外設定で扱う
- **確認できない操作は止める**: forbidden-commands は、判定できないときも起動できないときも止める。commit-secret-check と push-secret-check は、gitleaks で確認できない commit と push を止める。prompt-check・output-secret-mask・session-context は、エラーのときは通して作業を止めない
- **案内は定義から生成する**: 何が止まるかの一覧は hook の定義から作るので、説明が実装とずれない

## 開発

```bash
npm install         # 開発用の依存（typescript / vitest / biome）
npm run typecheck
npm test
npm run lint
```

このリポジトリは [Claude Code](https://claude.com/claude-code) で開発しています。
