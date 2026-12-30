/**
 * 推奨設定（sandbox と permissions）を自分の settings.json に足すスクリプト
 *
 * plugin からは sandbox も permissions も設定できないので、ユーザーが自分で実行する。
 *
 *   node src/setup-settings.ts <設定ディレクトリ>           # 変わる内容を表示するだけ（書き込まない）
 *   node src/setup-settings.ts <設定ディレクトリ> --apply   # バックアップを取ってから書き込む
 *
 * 対象は <設定ディレクトリ>/settings.json。ディレクトリは必ず指定し、既定のディレクトリは使わない。
 * 既存の設定は壊さない: 配列には無いものだけを足し、既存の値が推奨と違うときは残して知らせる。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isEntry } from "./lib/entry.ts";
import { type Change, mergeSettings, renderChanges } from "./settings/recommended.ts";

const USAGE =
  "使い方: node src/setup-settings.ts <設定ディレクトリ> [--apply]\n  例: node src/setup-settings.ts ~/.claude";

/**
 * コマンドライン引数から、設定ディレクトリ（絶対パス）と --apply の有無を読む
 *
 * ディレクトリが無い・2つ以上ある・知らないオプションがあるときは error を返す。
 */
export function parseArgs(
  args: string[],
  home: string = os.homedir(),
  cwd: string = process.cwd(),
): { dir: string; apply: boolean } | { error: string } {
  const unknown = args.filter((a) => a.startsWith("-") && a !== "--apply");
  if (unknown.length > 0) return { error: `知らないオプションです: ${unknown.join(" ")}` };
  const [dir, ...rest] = args.filter((a) => !a.startsWith("-"));
  if (dir === undefined) return { error: "設定ディレクトリを指定してください" };
  if (rest.length > 0) return { error: "設定ディレクトリは1つだけ指定してください" };
  return { dir: path.resolve(cwd, dir.replace(/^~(?=$|\/)/, home)), apply: args.includes("--apply") };
}

/**
 * 今の settings.json の中身（無ければ null）から、書き込む内容と変更の一覧を作る
 *
 * JSON として読めない、または中身がオブジェクトでないときは error を返す（書き込まない）。
 */
export function planSetup(
  currentText: string | null,
): { settings: Record<string, unknown>; changes: Change[] } | { error: string } {
  let current: unknown = {};
  if (currentText !== null && currentText.trim() !== "") {
    try {
      current = JSON.parse(currentText);
    } catch (err) {
      return {
        error: `settings.json を JSON として読めません: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  if (typeof current !== "object" || current === null || Array.isArray(current)) {
    return { error: "settings.json の中身がオブジェクトではありません" };
  }
  return mergeSettings(current as Record<string, unknown>);
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if ("error" in args) {
    console.error(`${args.error}\n${USAGE}`);
    process.exit(1);
  }
  if (!fs.existsSync(args.dir) || !fs.statSync(args.dir).isDirectory()) {
    console.error(`ディレクトリがありません: ${args.dir}`);
    process.exit(1);
  }
  const file = path.join(args.dir, "settings.json");
  const currentText = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : null;

  const plan = planSetup(currentText);
  if ("error" in plan) {
    console.error(`${plan.error}\n  file: ${file}`);
    process.exit(1);
  }

  console.log(`対象: ${file}`);
  const lines = renderChanges(plan.changes);
  if (lines.length === 0) {
    console.log("推奨設定はすべて入っています。変更はありません。");
    return;
  }
  for (const line of lines) console.log(line);

  const adds = plan.changes.filter((c) => c.kind === "add").length;
  if (adds === 0) {
    console.log("\n足すものはありません（既存の値を残した項目だけです）。");
    return;
  }
  if (!args.apply) {
    console.log("\n書き込むには --apply を付けて実行してください。");
    return;
  }

  if (currentText !== null) {
    const backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    fs.copyFileSync(file, backup);
    console.log(`\nバックアップ: ${backup}`);
  }
  fs.writeFileSync(file, `${JSON.stringify(plan.settings, null, 2)}\n`);
  console.log(`書き込みました: ${file}`);
}

if (isEntry(import.meta.url)) main();
