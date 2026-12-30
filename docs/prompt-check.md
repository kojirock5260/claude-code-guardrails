# prompt-check

> プロンプトに貼られた API キーやトークンを、会話（外部の LLM）に送る前に [gitleaks](https://github.com/gitleaks/gitleaks) で見つけて止める。UserPromptSubmit、fail-open。

止めたときは、ルール名と、値の先頭4文字と長さだけを表示し、取り除いて送り直すよう促す。

## 止めるもの

| プロンプトにあるもの | 例 |
|---|---|
| 形で分かるトークンや鍵 | GitHub・AWS・Anthropic・OpenAI・Slack のトークン、秘密鍵、JWT |
| 名前に手がかりのある値 | `DB_PASSWORD=<生成された値>` |
| パスワード入りの接続 URL | `postgres://user:<生成された値>@host/db` |

## gitleaks の使い方

入れ方は [push-secret-check の「gitleaks の使い方」](push-secret-check.md#gitleaks-の使い方)と同じ。何を秘密とみなすかは、gitleaks の既定のルールと、パスワード入りの接続 URL のルール。

作業中のリポジトリの gitleaks の設定（`.gitleaks.toml`・`.gitleaksignore`）は使わない。

## 処理フロー

```mermaid
flowchart TD
    A["stdin: UserPromptSubmit の JSON"] --> B{"読み込み / パース 成功?"}
    B -- "失敗" --> P["exit 0 : 通過（fail-open）"]
    B -- "成功" --> C["gitleaks で、プロンプトを検査する"]
    C -- "gitleaks が無い / 終えられない" --> P
    C -- "秘密なし" --> P
    C -- "秘密あり" --> Y["exit 2 : ブロック（値を伏せて示し、除去を促す）"]
    style Y fill:#ffd6d6,stroke:#c0392b
    style P fill:#d6f5d6,stroke:#27ae60
```

## 関連ファイル

- 実装: [`src/prompt-check.ts`](../src/prompt-check.ts)（テスト: [`prompt-check.test.ts`](../src/prompt-check.test.ts)）
- gitleaks の呼び出し: [`src/lib/gitleaks-text.ts`](../src/lib/gitleaks-text.ts)（テスト: [`gitleaks-text.test.ts`](../src/lib/gitleaks-text.test.ts)）
- gitleaks に渡す設定: [`src/lib/gitleaks-prompt.toml`](../src/lib/gitleaks-prompt.toml)
