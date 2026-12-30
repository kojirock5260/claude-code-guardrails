# forbidden-commands

> リモートを消す操作と、取ってきたスクリプトの実行を、実行の前に止める。PreToolUse（Bash）、**fail-closed**。

git の通信と `gh` は sandbox の外で動く（[推奨設定](recommended-settings.md)）。そのため、`git push --force` や `gh repo delete` は sandbox では止まらない。この hook がそこを受け持つ。

## 止めるもの

| 分類 | 止めるもの |
|---|---|
| リモートを消す操作 | `git push --force`・`-f`・`--delete`・`-d`・`--mirror`・`--prune`・`+branch`・`:branch`、`gh` の削除のサブコマンド（`gh repo delete`・`gh release delete-asset`・`gh project item-delete`・`gh secret remove` など）、`gh api -X DELETE` |
| 取ってきたスクリプトの実行 | `curl … \| sh`、`wget … \| sh` |

## 判定のしかた

コマンドの文字列をシェルと同じように部分に区切り、各部分の先頭のコマンド名と引数で判定する。

| 書き方 | 判定 |
|---|---|
| `cd app && git push --force` | 止める。`;` `&` `\|` `(` `)` と改行で区切って、部分ごとに見る |
| `sudo git push --force`、`timeout 5 git push --force`、`git tag -l \| xargs gh release delete` | 止める。別のコマンドを実行するコマンドは、読み飛ばして後ろを見る |
| `gh release -R o/r delete v1`、`gh repo deploy-key delete 1` | 止める。オプションとその値を読み飛ばして、サブコマンドの名前で見る（`gh release view delete` の `delete` はタグ名なので、当たらない）。3語め以降がサブコマンドか名前かは、入っている `gh` のコマンド一覧（`gh help reference`）で見分ける |
| `if [ -d x ]; then git push --force; fi` | 止める。`then`・`do`・`{` などの予約語も読み飛ばす |
| `find . -execdir git push --force \;`、`sh -c 'git push --force'`、`$(git push --force)` | 止める。中で実行されるコマンドも見る |
| `git commit -m "git push --force を消す"`、`rg "git push --force"`、heredoc の本文 | 通す。引数とデータの中の文は、コマンドではない |
| クォートが閉じないなど、読み切れないコマンド | クォートを読まない区切り方でも判定する（厳しい側に倒す） |

読み飛ばす語の一覧は、[`src/lib/shell.ts`](../src/lib/shell.ts) の `KEYWORDS` と `PREFIXES`。

## 起動できないとき

node が無い・古いなどで hook を起動できないときも、Bash をすべて止める（`hooks/hooks.json` の `onFailure: "block"`）。これが無いと、Claude Code はコマンドをそのまま実行する。[前提条件](../README.md#1-plugin-を入れる)の node を入れると直る。

## 処理フロー

```mermaid
flowchart TD
    S{"hook を起動できた?"} -- "No（node が無い等）" --> X0["Claude Code がブロック<br/>（onFailure: block）"]
    S -- "Yes" --> A["stdin: PreToolUse の JSON"]
    A --> B{"読み込み / パース 成功?"}
    B -- "失敗" --> X["exit 2 : fail-closed でブロック"]
    B -- "成功" --> C{"tool_name == Bash ?"}
    C -- "No" --> P["exit 0 : 通過"]
    C -- "Yes" --> D["部分に区切り、各部分を語に分ける"]
    D --> E{"先頭のコマンド名と引数が止める対象?"}
    E -- "Yes" --> Y["exit 2 : ブロック（理由を stderr へ）"]
    E -- "No" --> P
    style X0 fill:#ffd6d6,stroke:#c0392b
    style X fill:#ffd6d6,stroke:#c0392b
    style Y fill:#ffd6d6,stroke:#c0392b
    style P fill:#d6f5d6,stroke:#27ae60
```

## 関連ファイル

- 実装: [`src/forbidden-commands.ts`](../src/forbidden-commands.ts)（テスト: [`forbidden-commands.test.ts`](../src/forbidden-commands.test.ts)）
- コマンドの区切り: [`src/lib/shell.ts`](../src/lib/shell.ts)（テスト: [`shell.test.ts`](../src/lib/shell.test.ts)）
- Claude に伝える一覧: 各ルールの `message` から [`src/guard-summary.ts`](../src/guard-summary.ts) が生成する
