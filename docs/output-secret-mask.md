# output-secret-mask

> Bash の出力に秘密らしき文字列があれば、Claude に渡す前に [gitleaks](https://github.com/gitleaks/gitleaks) で見つけて伏せる。PostToolUse（Bash）、fail-open。

環境変数に入れた資格情報は、`env` や `printenv` の出力として Claude に見える。この hook は、コマンドの実行は止めず、Claude に見える出力だけを書き換える。

## 伏せるもの

| 出力 | Claude に渡るもの |
|---|---|
| `NPM_TOKEN=<値>` のように、名前に手がかりのある変数の値 | `NPM_TOKEN=[MASKED]` |
| GitHub のトークンや秘密鍵のように、形で分かる値 | `[MASKED]` |
| 見つかった値と同じ文字列（出力のほかの場所にあるもの） | `[MASKED]` |

stdout と stderr の両方を見る。伏せたときは、Claude には「伏せた値を別の方法で読み出さない」と伝え、ユーザーにはルール名を表示する（値は出さない）。

## gitleaks の使い方

入れ方は [push-secret-check の「gitleaks の使い方」](push-secret-check.md#gitleaks-の使い方)と同じ。何を秘密とみなすかは、gitleaks の既定のルール。

作業中のリポジトリの gitleaks の設定（`.gitleaks.toml`・`.gitleaksignore`）は使わない。リポジトリの中身で、検査を弱められないようにするため。行末に `gitleaks:allow` のある行は伏せない。

## 処理フロー

```mermaid
flowchart TD
    A["stdin: PostToolUse の JSON"] --> B{"Bash の、文字の出力がある?"}
    B -- "No / 読めない" --> P["何も出さない : 出力はそのまま"]
    B -- "Yes" --> C["gitleaks で、stdout と stderr を検査する"]
    C -- "gitleaks が無い / 終えられない" --> P
    C -- "秘密なし" --> P
    C -- "秘密あり" --> M["見つかった値を [MASKED] に置き換えた出力を返す<br/>（updatedToolOutput）"]
    style M fill:#fff3cd,stroke:#b8860b
    style P fill:#d6f5d6,stroke:#27ae60
```

## 関連ファイル

- 実装: [`src/output-secret-mask.ts`](../src/output-secret-mask.ts)（テスト: [`output-secret-mask.test.ts`](../src/output-secret-mask.test.ts)）
- gitleaks の呼び出し: [`src/lib/gitleaks-text.ts`](../src/lib/gitleaks-text.ts)（テスト: [`gitleaks-text.test.ts`](../src/lib/gitleaks-text.test.ts)）
- gitleaks に渡す設定: [`src/lib/gitleaks-default.toml`](../src/lib/gitleaks-default.toml)
