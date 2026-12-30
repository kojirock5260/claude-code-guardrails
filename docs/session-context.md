# session-context

> 何が止まるかを、セッションの開始時とサブエージェントの起動時に Claude に伝える。SessionStart・SubagentStart、ブロックしない。

何が止まるかを Claude が知らないと、止められてから迂回を試みたり、同じコマンドを言い換えて繰り返したりする。だから先に伝える。compact の後にも発火するので、コンテキストを圧縮しても案内は消えない。サブエージェントは親の会話の案内を受け取らないので、起動時に同じ案内を渡す。

## 伝えること

| 案内 | 内容 | 原本 |
|---|---|---|
| 秘密ファイルの約束 | 変数展開やコマンド置換を経由して読まない。止められたら、迂回せずユーザーに報告する | `src/guard-summary.ts` |
| ブロック対象の一覧 | [forbidden-commands](forbidden-commands.md)・[commit-secret-check](commit-secret-check.md)・[push-secret-check](push-secret-check.md) が止めるもの。止められたら、言い換えで同じ結果を起こさない。プロジェクトに元からある手段（`package.json` の scripts など）は使ってよい | 各ルールの `message` と、commit-secret-check・push-secret-check の `SUMMARY` |
| sandbox の外で動かすコマンドの呼び方 | `git push`・`gh`・`docker` などは単独で呼ぶ。commit の署名に失敗しても、署名を外してやり直さない | 推奨設定の `excludedCommands` |
| git worktree の作り方と入り方 | `git worktree add` ではなく EnterWorktree ツールで作る。すでにある worktree には、`cd` や `git -C` ではなく EnterWorktree の `path` で入る | `src/guard-summary.ts` |

セッションの開始時には、gitleaks があるかも調べる。無ければ、ユーザーには画面の表示で、Claude には案内で、`git commit` と `git push` が止まることと入れ方（`brew install gitleaks`）を知らせる。

推奨設定に、`settings.json` にまだ入っていない項目があるかも調べる。あれば、ユーザーに画面の表示で、足りない項目と入れるコマンドを知らせる。plugin を更新しても `settings.json` は変わらないので、推奨設定が増えたときに気づける。`settings.json` は書き換えない。

一覧は hook の定義から生成するので、hook を変えれば案内も追従する。

## しくみ

`src/guard-summary.ts` が案内文を作り、`hookSpecificOutput.additionalContext` として stdout に出す。Claude Code がそれを Claude のコンテキストに入れる。どちらの場面で呼ばれたかは、`hooks/hooks.json` が引数で渡す。生成に失敗しても exit 0 で通し、セッションの開始は止めない。

## 関連ファイル

- 実装: [`src/session-context.ts`](../src/session-context.ts)（テスト: [`session-context.test.ts`](../src/session-context.test.ts)）
- 案内文の生成: [`src/guard-summary.ts`](../src/guard-summary.ts)（テスト: [`guard-summary.test.ts`](../src/guard-summary.test.ts)）
