/**
 * UserPromptSubmit hook: プロンプトに含まれる秘密のブロック
 *
 * ユーザーが誤って貼り付けた API キーやトークンが、会話（外部の LLM）へ流れる前に止める。
 * プロンプトを gitleaks に標準入力で渡して検査する。何を秘密とみなすかは、gitleaks の既定のルールと、
 * パスワード入りの接続 URL（lib/gitleaks-prompt.toml）。
 *
 * ユーザー入力起点の露出防止であり、検査できないとき（gitleaks が無い・時間内に終わらない等）は通す
 * （fail-open。hook の不具合でプロンプト送信自体を止めない）。
 */
import { fileURLToPath } from "node:url";
import { isEntry } from "./lib/entry.ts";
import { type Scan, type Secret, scanText } from "./lib/gitleaks-text.ts";
import { parseStdin, readStdin } from "./lib/stdin.ts";
import type { CheckResult, PromptInput } from "./lib/types.ts";

/** gitleaks に渡す設定のファイル（既定のルールと、パスワード入りの接続 URL） */
const CONFIG_PATH = fileURLToPath(new URL("./lib/gitleaks-prompt.toml", import.meta.url));

/** プロンプトを gitleaks で検査する */
export const scanPrompt: Scan = (text) => scanText(text, CONFIG_PATH);

/** 表示用に伏せる。先頭4文字と長さだけ残す */
function mask(value: string): string {
  if (value.length <= 8) return "****";
  return `${value.slice(0, 4)}…（${value.length}文字）`;
}

/** ブロック文に添える一覧。ルール名と、伏せた値を並べる */
function listSecrets(secrets: Secret[]): string {
  return secrets.map((s) => `  - ${s.rule}: ${mask(s.value)}`).join("\n");
}

/** プロンプトを検査し、秘密らしき文字列があればブロックする */
export function check(prompt: string, scan: Scan = scanPrompt): CheckResult {
  if (prompt.trim() === "") return { blocked: false, message: "" };
  const secrets = scan(prompt);
  if (!secrets || secrets.length === 0) return { blocked: false, message: "" };

  return {
    blocked: true,
    message: [
      "BLOCKED: プロンプトに秘密らしき文字列が含まれています",
      listSecrets(secrets),
      "",
      "該当部分を取り除いて、もう一度送ってください。",
    ].join("\n"),
  };
}

async function main(): Promise<void> {
  try {
    const raw = await readStdin();
    const data = parseStdin<PromptInput>(raw);
    const result = check(data.prompt ?? "");

    if (result.blocked) {
      console.error(result.message);
      process.exit(2);
    }
  } catch {
    // 予期しないエラーは通過させる（hook のクラッシュで全プロンプトが止まるのを防ぐ）
  }
  process.exit(0);
}

if (isEntry(import.meta.url)) main();
