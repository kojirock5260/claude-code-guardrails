# 推奨設定（sandbox と permissions）

> 秘密ファイルの読み取りと外部への送信を、Claude Code 本体の sandbox と permissions で止める。入れ方は [README](../README.md#2-推奨設定を入れる)、中身は [`src/settings/recommended.ts`](../src/settings/recommended.ts)。

## 3つの役割

| 仕組み | 受け持つこと |
|---|---|
| permissions の deny | Read・Edit ツールから秘密ファイルを守る。`Read` の deny は sandbox にも加わるので、Bash とそこから起動したプログラムからの読み取りも止まる |
| sandbox | Bash のファイルとネットワークへのアクセスを OS のレベルで絞る。書き込めるのは作業ディレクトリと一時ディレクトリだけ |
| auto モードの審査 | 作業ディレクトリの中で何を実行するかを、実行の前に Claude Code 本体が判定する |

sandbox は macOS・Linux・WSL2 で動く。Linux と WSL2 では `bubblewrap` と `socat` が要る（[公式ドキュメント](https://code.claude.com/docs/en/sandboxing)）。

## 設定の理由

| 設定 | 理由 |
|---|---|
| `permissions.deny` | `~/**/` 起点にして、作業ディレクトリの外の秘密ファイルにも効かせる |
| `permissions.ask` | `CLAUDE.md` と skills は Claude の振る舞いを変えるので、書き換える前に確認する（auto モードでも確認が出る） |
| `disableBypassPermissionsMode: "disable"` | bypassPermissions モードは auto モードの審査をせず、sandbox が許可していない接続先にもそのままつながる。`--dangerously-skip-permissions` を付けて起動しても、このモードでは始まらない |
| `allowUnsandboxedCommands: false` | sandbox で失敗したコマンドを、外でやり直す抜け道を閉じる |
| `excludedCommands` の `git push`・`pull`・`fetch`・`clone` | sandbox の中の ssh は、macOS ではつながらず、Linux では秘密鍵を読めない |
| `excludedCommands` の `gh` | macOS の sandbox では TLS の検証に失敗しうる |
| `excludedCommands` の `docker` | sandbox の中からは docker のソケットにつなげない |
| `excludedCommands` の `mmdc` | 起動するヘッドレス Chromium が、sandbox の中では動かない |
| `filesystem.allowRead` | sandbox は `~/.gnupg` を既定で隠す（Claude Code v2.1.341 から）。commit の署名で gpg が読む設定（`gpg.conf`・`common.conf`）と公開鍵（`pubring.kbx`）だけを読めるようにする。秘密鍵は隠したまま |
| `allowUnixSockets` | commit の署名で、gpg が gpg-agent と keyboxd につなぐ。commit 自体は sandbox の中に残るので、pre-commit などの git の hook も中で動く |
