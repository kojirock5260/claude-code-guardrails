/**
 * PostToolUse(Bash): Bash の出力にある秘密らしき文字列を、Claude に渡す前に伏せる
 *
 * 環境変数に入れた資格情報は、`env` や `printenv` の出力として Claude に見える。秘密ファイルの deny は、ここには
 * 効かない。変数の名前を並べて隠す方法は、知っている名前しか守れないので、出力のほうを検査する。
 *
 * 出力（stdout と stderr）を gitleaks に標準入力で渡し、見つかった値を MASK に置き換えた出力を返す
 * （updatedToolOutput）。同じ値は、出力のどこにあっても置き換える。何を秘密とみなすかは gitleaks の既定のルール。
 * 作業中のリポジトリの gitleaks の設定は読ませない（読ませると、リポジトリの中身で検査を弱められる）。
 *
 * コマンドは実行済みで、変わるのは Claude に見える出力だけ。変数を使うこと自体は止めない。
 * 検査できないとき（gitleaks が無い・時間内に終わらない等）は、出力をそのまま通す（fail-open）。
 */
import { fileURLToPath } from "node:url";
import { isEntry } from "./lib/entry.ts";
import { type Scan, type Secret, scanText } from "./lib/gitleaks-text.ts";
import { parseStdin, readStdin } from "./lib/stdin.ts";
import type { ToolResultInput } from "./lib/types.ts";

/** 伏せた値の代わりに置く文字列 */
export const MASK = "[MASKED]";

/** 伏せたときに Claude に渡す案内。伏せた値を別の方法で読み出させない */
export const NOTE_FOR_CLAUDE = `claude-code-guardrails（output-secret-mask）が、このコマンドの出力にあった秘密らしき値を ${MASK} に置き換えた。伏せた値を、別の書き方やコマンドで読み出さない。値そのものが要る作業は、ユーザーに依頼する。`;

/** 値の場所を特定できず、出力を丸ごと伏せたときに stdout に置く文 */
export const WHOLE_OUTPUT_MASKED = `${MASK} 秘密らしき値を含む出力なので、全体を伏せた`;

/** 伏せたときにユーザーに見せる表示。ルール名だけを出し、値は出さない */
export function noteForUser(rules: string[]): string {
  return `claude-code-guardrails: Bash の出力にあった秘密らしき値を伏せました（${[...new Set(rules)].join("、")}）`;
}

/** gitleaks に渡す設定のファイル（既定のルールだけを使う） */
const CONFIG_PATH = fileURLToPath(new URL("./lib/gitleaks-default.toml", import.meta.url));

/** text の中の値をすべて MASK に置き換える。count は置き換えた数 */
export function maskText(text: string, secrets: Secret[]): { text: string; count: number } {
  let out = text;
  let count = 0;
  for (const { value } of secrets) {
    const parts = out.split(value);
    count += parts.length - 1;
    out = parts.join(MASK);
  }
  return { text: out, count };
}

/** 出力を、gitleaks の既定のルールで検査する */
export const scanOutput: Scan = (text) => scanText(text, CONFIG_PATH);

/** Bash の tool_response のうち、文字の出力を持つもの。画像の出力や、形の違うものは null */
function textResponse(v: unknown): (Record<string, unknown> & { stdout: string; stderr: string }) | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.stdout !== "string" || r.isImage === true) return null;
  return { ...r, stdout: r.stdout, stderr: typeof r.stderr === "string" ? r.stderr : "" };
}

/**
 * stdin の生 JSON から、hook の出力（stdout に出す JSON）を決める。伏せるものが無ければ null
 *
 * 読めない入力と、検査できなかった出力は、そのまま通す（fail-open）。
 */
export function decide(raw: string, scan: Scan = scanOutput): string | null {
  let response: ReturnType<typeof textResponse>;
  try {
    const data = parseStdin<ToolResultInput>(raw);
    if (data.tool_name !== "Bash") return null;
    response = textResponse(data.tool_response);
  } catch {
    return null;
  }
  if (!response) return null;
  const { stdout, stderr } = response;
  if (`${stdout}${stderr}`.trim() === "") return null;

  const secrets = scan(stderr === "" ? stdout : `${stdout}\n${stderr}`);
  if (!secrets || secrets.length === 0) return null;

  const out = maskText(stdout, secrets);
  const err = maskText(stderr, secrets);
  // gitleaks が見つけたのに、値が出力にそのままの形では無い。場所が分からないので、全体を伏せる
  const whole = out.count + err.count === 0;
  return JSON.stringify({
    systemMessage: noteForUser(secrets.map((s) => s.rule)),
    hookSpecificOutput: {
      hookEventName: "PostToolUse",
      additionalContext: NOTE_FOR_CLAUDE,
      updatedToolOutput: {
        ...response,
        stdout: whole ? WHOLE_OUTPUT_MASKED : out.text,
        stderr: whole ? "" : err.text,
      },
    },
  });
}

async function main(): Promise<void> {
  try {
    const output = decide(await readStdin());
    if (output) console.log(output);
  } catch {
    // 予期しないエラーは通す（hook の不具合で、コマンドの出力を失わせない）
  }
  process.exit(0);
}

if (isEntry(import.meta.url)) main();
