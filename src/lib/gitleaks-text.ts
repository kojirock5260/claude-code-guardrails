/**
 * gitleaks に文字列を標準入力で渡して、秘密らしき値を探す
 *
 * prompt-check（プロンプト）と output-secret-mask（Bash の出力）が使う。何を秘密とみなすかは、呼ぶ側が渡す
 * gitleaks の設定で決まる。設定を明示して渡すので、作業中のリポジトリの `.gitleaks.toml` と環境変数
 * GITLEAKS_CONFIG は読まれない（読ませると、リポジトリの中身で検査を弱められる）。
 *
 * 結果には値そのものを持つ（伏せる・場所を示すのに要る）。呼ぶ側は、値を表示やログに出さない。
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { LEAK_EXIT_CODE } from "./gitleaks.ts";

/**
 * gitleaks に渡す引数
 *
 * レポートは標準出力に書かせる（`-`。gitleaks 8.21.3 から）。見つけた値がレポートに入るので、ファイルには書かせない。
 */
export function textScanArgs(configPath: string): string[] {
  return [
    "stdin",
    `--config=${configPath}`,
    "--no-banner",
    "--no-color",
    "--log-level=error",
    `--exit-code=${LEAK_EXIT_CODE}`,
    "--report-format=json",
    "--report-path=-",
  ];
}

/** gitleaks が見つけた値 */
export interface Secret {
  rule: string;
  value: string;
}

/**
 * gitleaks の JSON レポートから、見つかった値を取り出す
 *
 * 同じ値は1つにまとめ、長い順に並べる（短い値が長い値の一部でも、長い値を先に丸ごと置き換えられる）。
 */
export function parseSecrets(json: string): Secret[] {
  const data: unknown = JSON.parse(json);
  if (!Array.isArray(data)) throw new Error("gitleaks のレポートが配列ではありません");
  const ruleByValue = new Map<string, string>();
  for (const item of data) {
    const f = item as Record<string, unknown>;
    const value = typeof f.Secret === "string" ? f.Secret : "";
    if (value !== "" && !ruleByValue.has(value)) ruleByValue.set(value, String(f.RuleID ?? ""));
  }
  return [...ruleByValue]
    .map(([value, rule]) => ({ rule, value }))
    .sort((a, b) => b.value.length - a.value.length);
}

/** gitleaks の終了コードと標準出力から、見つかった値を決める。null は検査できなかった */
export function interpretRun(status: number | null, stdout: string): Secret[] | null {
  if (status === 0) return [];
  if (status !== LEAK_EXIT_CODE) return null;
  try {
    return parseSecrets(stdout);
  } catch {
    return null;
  }
}

/** 文字列を検査して、見つかった値を返す。null は検査できなかった */
export type Scan = (text: string) => Secret[] | null;

/** 検査にかける時間の上限。1 件の検査は 50ms ほどで終わる */
const SCAN_TIMEOUT_MS = 10_000;

/** text を、configPath の設定で gitleaks に検査させる。null は検査できなかった（gitleaks が無い・時間内に終わらない等） */
export function scanText(
  text: string,
  configPath: string,
  timeoutMs: number = SCAN_TIMEOUT_MS,
): Secret[] | null {
  // 設定のファイルがあるディレクトリで動かす（作業中のリポジトリの .gitleaksignore を読ませない）
  const cwd = path.dirname(configPath);
  try {
    const r = spawnSync("gitleaks", textScanArgs(configPath), {
      cwd,
      input: text,
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "ignore"],
      timeout: timeoutMs,
      maxBuffer: 64 * 1024 * 1024,
    });
    return interpretRun(r.status, r.stdout ?? "");
  } catch {
    return null;
  } finally {
    // 8.21.3 より前の gitleaks は `-` をファイル名として扱い、見つけた値を「-」というファイルに書く。残さない
    fs.rmSync(path.join(cwd, "-"), { force: true });
  }
}
