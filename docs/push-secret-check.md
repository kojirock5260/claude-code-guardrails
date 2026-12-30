# push-secret-check

> Claude が `git push` する前に、push するコミットを [gitleaks](https://github.com/gitleaks/gitleaks) で検査し、秘密らしき文字列があれば止める。PreToolUse（Bash）。gitleaks で確認できない push も止める。

## 止めるもの

| 場合 | Claude への案内 |
|---|---|
| まだリモートに無いコミットの追加行に、gitleaks が秘密らしき文字列を見つけた | ファイル・行・ルール名を示す（値は伏せる） |
| 他のコマンドの後ろにつないだ push（`git commit … && git push`、`cd sub && git push`） | `git push` を単独で呼ぶ |
| gitleaks が無い、120 秒で終わらない、検査を終えられない | push をユーザーに頼む |

つないだ push を止めるのは、hook が動くのがコマンドの実行前で、push するコミットがまだ無いから。

## gitleaks の使い方

gitleaks 8.21.3 以上を PATH に入れておく（`brew install gitleaks`）。入っていなければ、[session-context](session-context.md) がセッションの開始時に知らせる。何を秘密とみなすかは、gitleaks の既定のルール。

リポジトリの gitleaks の設定（`.gitleaks.toml`）は、そのまま使う。誤検知として除外設定（`.gitleaks.toml` の allowlist、`.gitleaksignore`、行末の `gitleaks:allow`）に登録したものは、止めない。

commit の前の検査（[commit-secret-check](commit-secret-check.md)）も、同じしくみで gitleaks を使う。

## 見るコミット

push する対象のうち、まだリモートに無いコミット（`git log --remerge-diff <対象> --not --remotes`）。merge コミットは、merge の結果に手で加えた行（競合の解消など）を見る。git 2.36 以上が要る。

| 呼び方 | 対象 |
|---|---|
| `git push`（refspec なし） | 今のブランチ |
| `git push origin feat v1:release` | `feat` と `v1` |
| `--all` / `--tags` | ブランチ・タグすべて |
| 絞れないとき（`"$BRANCH"` のような展開、ワイルドカード、手元に無い名前） | 手元の、まだリモートに無いコミットすべて |

`git -C dir push` は `dir` のリポジトリを見る。git worktree の中からの push も同じように見る。

## 処理フロー

```mermaid
flowchart TD
    A["stdin: PreToolUse の JSON"] --> B{"Bash で git push ?"}
    B -- "No / 読めない" --> P["exit 0 : 通過"]
    B -- "Yes" --> K{"push の前に他のコマンドがある?"}
    K -- "Yes" --> Y3["exit 2 : 確認できないので止め、<br/>git push を単独で呼ぶよう案内"]
    K -- "No" --> R{"git のリポジトリの中?"}
    R -- "No" --> P
    R -- "Yes" --> C["gitleaks で、push する対象のうち<br/>まだリモートに無いコミットを検査する"]
    C -- "gitleaks が無い / 終えられない" --> Y2["exit 2 : 確認できないので止め、<br/>push をユーザーに頼むよう案内"]
    C -- "秘密あり" --> Y["exit 2 : ブロック（ファイル・行・ルール名だけを出し、値は伏せる）"]
    C -- "秘密なし" --> P
    style Y fill:#ffd6d6,stroke:#c0392b
    style Y2 fill:#ffd6d6,stroke:#c0392b
    style Y3 fill:#ffd6d6,stroke:#c0392b
    style P fill:#d6f5d6,stroke:#27ae60
```

## 関連ファイル

- 実装: [`src/push-secret-check.ts`](../src/push-secret-check.ts)（テスト: [`push-secret-check.test.ts`](../src/push-secret-check.test.ts)）
- gitleaks の呼び出し: [`src/lib/gitleaks.ts`](../src/lib/gitleaks.ts)（テスト: [`gitleaks.test.ts`](../src/lib/gitleaks.test.ts)）
