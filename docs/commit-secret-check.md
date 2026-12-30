# commit-secret-check

> Claude が `git commit` する前に、stage 済みの変更を [gitleaks](https://github.com/gitleaks/gitleaks) で検査し、秘密らしき文字列があれば止める。PreToolUse（Bash）。gitleaks で確認できない commit も止める。

push の前にも同じ検査がある（[push-secret-check](push-secret-check.md)）。commit の前に止めるので、秘密がコミットに入らず、値を取り除いて stage し直すだけで済む。

## 止めるもの

| 場合 | Claude への案内 |
|---|---|
| stage 済みの変更の追加行に、gitleaks が秘密らしき文字列を見つけた | ファイル・行・ルール名を示す（値は伏せる） |
| 他のコマンドの後ろにつないだ commit（`git add . && git commit`、`cd sub && git commit`） | `git add` などを先に済ませ、`git commit` を単独で呼ぶ |
| stage していない変更も含める commit（`-a`、`--include`、`--only`、パスの指定） | `git add` で stage してから、`-a` やパスを付けずに呼ぶ |
| gitleaks が無い、120 秒で終わらない、検査を終えられない | commit をユーザーに頼む |

つないだ commit と `-a` を止めるのは、hook が動くのがコマンドの実行前で、何がコミットに入るかがまだ決まっていないから。

## 見る変更

stage 済みの変更（`git diff --staged`）。`git -C dir commit` は `dir` のリポジトリを見る。git worktree の中の commit も同じように見る。

merge の競合を解消する commit では、相手側のコミットから入ってくる変更も stage されている。stage 済みの内容が相手側のコミット（`MERGE_HEAD`）と同じファイルは対象から外し、競合を解消したファイルを見る。

gitleaks の入れ方と、リポジトリの除外設定の扱いは、[push-secret-check の「gitleaks の使い方」](push-secret-check.md#gitleaks-の使い方)と同じ。

## 処理フロー

```mermaid
flowchart TD
    A["stdin: PreToolUse の JSON"] --> B{"Bash で git commit ?"}
    B -- "No / 読めない" --> P["exit 0 : 通過"]
    B -- "Yes" --> K{"前に他のコマンドがある /<br/>stage していない変更も含める?"}
    K -- "Yes" --> Y3["exit 2 : 確認できないので止め、git add を済ませて<br/>git commit を単独で呼ぶよう案内"]
    K -- "No" --> R{"git のリポジトリの中?"}
    R -- "No" --> P
    R -- "Yes" --> C["gitleaks で、stage 済みの変更を検査する"]
    C -- "gitleaks が無い / 終えられない" --> Y2["exit 2 : 確認できないので止め、<br/>commit をユーザーに頼むよう案内"]
    C -- "秘密あり" --> Y["exit 2 : ブロック（ファイル・行・ルール名だけを出し、値は伏せる）"]
    C -- "秘密なし" --> P
    style Y fill:#ffd6d6,stroke:#c0392b
    style Y2 fill:#ffd6d6,stroke:#c0392b
    style Y3 fill:#ffd6d6,stroke:#c0392b
    style P fill:#d6f5d6,stroke:#27ae60
```

## 関連ファイル

- 実装: [`src/commit-secret-check.ts`](../src/commit-secret-check.ts)（テスト: [`commit-secret-check.test.ts`](../src/commit-secret-check.test.ts)）
- gitleaks の呼び出し: [`src/lib/gitleaks.ts`](../src/lib/gitleaks.ts)（テスト: [`gitleaks.test.ts`](../src/lib/gitleaks.test.ts)）
