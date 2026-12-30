/**
 * SessionStart / SubagentStart hook: ガードの案内を Claude のコンテキストに注入する
 *
 * 何が hook で止まるかを Claude が知らないと、止められてから迂回を試みたり、
 * 同じコマンドを言い換えて繰り返したりする。セッション開始時（startup / resume /
 * clear / compact / fork）に、hook の定義から生成した案内を additionalContext として渡す。
 * compact の後にも再注入されるので、コンテキスト圧縮で失われない。
 *
 * サブエージェントは親の会話の案内を受け取らないので、起動時（SubagentStart）にも同じ案内を渡す。
 * どちらの場面で呼ばれたかは、hooks.json が引数で渡す。
 *
 * セッション開始時には gitleaks があるかも調べる。無いと commit-secret-check と push-secret-check が commit と push を
 * 止めるので、作業の途中で気づくことにならないよう、ユーザーには表示（systemMessage）で、Claude には案内で知らせる。
 *
 * 推奨設定に、settings.json にまだ入っていない項目があるかも調べる。plugin を更新しても settings.json は
 * 変わらないので、推奨設定が増えたときは、設定スクリプト（setup-settings.ts）をもう一度実行する必要がある。
 * 気づけるよう、ユーザーに表示で知らせる。settings.json は書き換えない。
 *
 * 注入に失敗しても作業は止めない（fail-open）。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { renderSessionContext } from "./guard-summary.ts";
import { isEntry } from "./lib/entry.ts";
import { hasGitleaks } from "./lib/gitleaks.ts";
import { planSetup } from "./setup-settings.ts";

/** 案内を渡す場面。SessionStart は親の会話、SubagentStart はサブエージェント */
export type ContextEvent = "SessionStart" | "SubagentStart";

/** hooks.json が渡す引数から場面を決める。引数が無いときは SessionStart */
export function parseEvent(arg: string | undefined): ContextEvent {
  return arg === "SubagentStart" ? "SubagentStart" : "SessionStart";
}

/** gitleaks が無いとき、ユーザーに見せる表示 */
export const GITLEAKS_MISSING_FOR_USER =
  "claude-code-guardrails: gitleaks が見つかりません。このままだと Claude の git commit と git push は止まります。`brew install gitleaks` で入れてください。";

/** gitleaks が無いとき、Claude に渡す案内 */
export const GITLEAKS_MISSING_FOR_CLAUDE = [
  "## gitleaks が見つからない",
  "",
  "この環境には gitleaks が入っていない。commit する変更と push するコミットを検査できないので、`git commit` と `git push` は hook が止める。",
  "ユーザーには、セッションの開始時に表示で知らせてある。commit や push が要る作業では、先に gitleaks を入れてもらう（`brew install gitleaks`）。",
].join("\n");

/** 表示に挙げる項目の数。これより多いときは、残りを件数で示す */
const MAX_KEYS_SHOWN = 3;

/**
 * 推奨設定のうち、settings.json にまだ入っていない項目のキー（同じキーは1つ）
 *
 * currentText は settings.json の中身（ファイルが無ければ null）。推奨と違う値にしてある項目は数えない
 * （設定スクリプトも書き換えない）。JSON として読めないときは空を返す。
 */
export function missingSettingKeys(currentText: string | null): string[] {
  const plan = planSetup(currentText);
  if ("error" in plan) return [];
  return [...new Set(plan.changes.filter((c) => c.kind === "add").map((c) => c.key))];
}

/** 推奨設定に入っていない項目があるとき、ユーザーに見せる表示。command は、内容を確かめるコマンド */
export function settingsMissingForUser(keys: string[], command: string): string {
  const rest = keys.length - MAX_KEYS_SHOWN;
  const shown = keys.slice(0, MAX_KEYS_SHOWN).join("・") + (rest > 0 ? ` ほか ${rest} 件` : "");
  return `claude-code-guardrails: 推奨設定に、まだ入っていない項目があります（${shown}）。\`${command}\` で内容を確かめ、\`--apply\` を付けて入れてください。`;
}

/** 表示するコマンドの中のパス。ホームの下は ~ で始め、シェルが区切る文字があればクォートする */
export function displayPath(p: string, home: string = os.homedir()): string {
  if (!/^[\w./@+-]+$/.test(p)) return `'${p.replaceAll("'", "'\\''")}'`;
  if (p === home) return "~";
  return p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
}

/** 設定ディレクトリの settings.json に足りない推奨設定があれば、その表示。無ければ・調べられなければ空文字 */
function settingsNotice(): string {
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
    const file = path.join(dir, "settings.json");
    const keys = missingSettingKeys(fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : null);
    if (keys.length === 0) return "";
    const script = path.join(import.meta.dirname, "setup-settings.ts");
    return settingsMissingForUser(keys, `node ${displayPath(script)} ${displayPath(dir)}`);
  } catch {
    return "";
  }
}

/**
 * hook の JSON 出力（stdout に1行で出す）
 *
 * gitleaksMissing が true なら、ユーザーへの表示と Claude への案内を足す。settingsNotice が空でなければ、
 * ユーザーへの表示に足す。
 */
export function buildOutput(
  event: ContextEvent = "SessionStart",
  gitleaksMissing = false,
  settingsNotice = "",
): string {
  const context = renderSessionContext();
  const messages = [gitleaksMissing ? GITLEAKS_MISSING_FOR_USER : "", settingsNotice].filter((m) => m !== "");
  return JSON.stringify({
    ...(messages.length > 0 ? { systemMessage: messages.join("\n") } : {}),
    hookSpecificOutput: {
      hookEventName: event,
      additionalContext: gitleaksMissing ? `${context}\n\n${GITLEAKS_MISSING_FOR_CLAUDE}` : context,
    },
  });
}

function main(): void {
  try {
    const event = parseEvent(process.argv[2]);
    // サブエージェントの起動のたびには調べない（commit や push のときには、どのみち hook が止めて知らせる）
    const start = event === "SessionStart";
    console.log(buildOutput(event, start && !hasGitleaks(), start ? settingsNotice() : ""));
  } catch {
    // 案内を出せなくても通す（ガード自体は各 hook が別途効いている）
  }
  process.exit(0);
}

if (isEntry(import.meta.url)) main();
