# claude-code-guardrails の開発指示

このリポジトリは Claude Code の hook 集（plugin）。hook が Claude に守らせる案内は
`src/guard-summary.ts` が hook の定義から生成し、session-context hook がセッション開始時に注入する。
このファイルは「このリポジトリを開発するとき」の指示で、利用者には配られない。

## 変更時の約束

- ロジックは純粋関数にし、stdin と exit を担う入口と分ける。テストはロジックに対して書く
- hook を足す・変えるときは、`hooks/hooks.json`・`docs/<hook>.md`・README の一覧を合わせる
- ブロック対象の説明を散文で別に書かない。原本は各パターンの `message` で、一覧は生成する
- 検証は `npm run typecheck`・`npm test`・`npm run lint` の3つを通す

## セキュリティ

- 環境変数ファイル・認証情報・鍵などの秘密ファイルを、変数展開（`cat $f`）やコマンド置換（`cat $(...)`）経由で読まない
- ガードを迂回する読み方をしない。直接パスでブロックされたら、迂回せずユーザーに報告する
