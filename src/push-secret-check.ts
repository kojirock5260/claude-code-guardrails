/**
 * PreToolUse(Bash): push の前に、まだリモートに無いコミットの秘密を gitleaks で検出する
 *
 * Claude が `git push` を実行しようとしたら、push するコミットのうちまだリモートに無いもの
 * （`git log <push する対象> --not --remotes`）を gitleaks に検査させる。
 * merge コミットは、merge の結果に手で加えた行（競合の解消など）を見る。
 * 秘密らしき文字列があれば push を止める。メッセージにはルール名とファイルだけを出し、値は出さない。
 *
 * 見られるのは、この hook が動く時点（コマンドの実行前）にあるコミットだけ。`git commit … && git push` のように
 * 他のコマンドの後ろにつないだ push は、push するコミットがまだ無いので確認できない。そのため止めて、
 * git push を単独で呼ぶよう案内する。
 *
 * git のフックではなく Claude Code の hook にしているのは、git の設定（core.hooksPath）に触れずに済むため。
 * 対象は Claude が実行する push だけ。
 *
 * gitleaks が無い・検査を終えられないときは止め、push をユーザーに頼むよう案内する。
 * git のリポジトリの外など、push 自体が成り立たないときは通す。gitleaks の呼び方は lib/gitleaks.ts。
 */
import * as path from "node:path";
import { isEntry } from "./lib/entry.ts";
import { runScan, type ScanResult, type Verdict, verdict, type Wording } from "./lib/gitleaks.ts";
import { findGitCalls } from "./lib/shell.ts";
import { parseStdin, readStdin } from "./lib/stdin.ts";
import type { ToolUseInput } from "./lib/types.ts";

/** この hook が止めるもの（セッション開始時の案内に載せる） */
export const SUMMARY =
  "push するコミットに秘密らしき文字列がある git push（gitleaks で確認する。gitleaks が無い・確認を終えられないときも止まるので、その push はユーザーに頼む）";
export const CHAINED_SUMMARY =
  "他のコマンドの後ろにつないだ git push（`git commit … && git push` など。push するコミットを実行前に確認できないので、git push は単独で呼ぶ）";

/** 手元の、まだリモートに無いコミットすべて（push する対象を絞れないときに見る） */
const ALL_LOCAL = ["HEAD", "--branches", "--tags"];

/** git push のオプションのうち、次の語を値に取るもの */
const PUSH_OPTIONS_WITH_VALUE = new Set(["-o", "--push-option", "--receive-pack", "--exec"]);

/** `git log` にそのまま渡せる対象（ブランチ名・タグ名・コミット。変数の展開などを含まない） */
const PLAIN_REV = /^[\w.@/][\w.@/^~{}-]*$/;

/**
 * `git push` の引数から、push する対象を `git log` に渡す形で返す
 *
 *   git push / git push origin          → HEAD（今のブランチ）
 *   git push origin feat v1:release     → feat と v1（: の左が手元の側）
 *   git push --all / --tags             → --branches / --tags
 *
 * 絞れないとき（変数の展開を含む・ワイルドカード・--repo 等）は、手元のまだリモートに無いコミットすべてを見る。
 */
export function pushedRevs(args: string[]): string[] {
  const revs: string[] = [];
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--repo" || a.startsWith("--repo=")) return ALL_LOCAL;
    if (a === "--all" || a === "--branches" || a === "--mirror") revs.push("--branches");
    if (a === "--tags" || a === "--mirror") revs.push("--tags");
    if (PUSH_OPTIONS_WITH_VALUE.has(a)) i++;
    else if (!a.startsWith("-")) positional.push(a);
  }
  // 最初の語は送信先。残りが refspec
  const refspecs = positional.slice(1);
  for (let i = 0; i < refspecs.length; i++) {
    let spec = refspecs[i].replace(/^\+/, "");
    // `tag v1` は refs/tags/v1 と同じ
    if (spec === "tag") spec = `refs/tags/${refspecs[++i] ?? ""}`;
    if (spec === ":") {
      revs.push("--branches"); // 同じ名前のブランチすべて
      continue;
    }
    const src = spec.split(":")[0];
    if (src === "") continue; // :branch は削除で、送るコミットは無い
    if (!PLAIN_REV.test(src)) return ALL_LOCAL;
    revs.push(src);
  }
  return revs.length > 0 ? revs : ["HEAD"];
}

/** コマンドの中の git push */
export interface GitPush {
  /** `-C dir` で指定された作業ディレクトリ */
  dir?: string;
  /** push する対象（`git log` に渡す形） */
  revs: string[];
  /** 同じ呼び出しの中で、この push より前に他のコマンドがある */
  chained: boolean;
}

/**
 * コマンドの中の `git push` を探す
 *
 * 複数あれば、他のコマンドの後ろにあるものを優先して返す。無ければ null。
 */
export function findGitPush(command: string): GitPush | null {
  const calls = findGitCalls(command, "push");
  const call = calls.find((c) => c.chained) ?? calls[0];
  return call ? { dir: call.dir, revs: pushedRevs(call.rest), chained: call.chained } : null;
}

/** dir のリポジトリの、revs から辿れるコミットのうち、まだリモートに無いものを検査する */
export function scanUnpushed(dir: string, revs: string[], timeoutMs?: number): ScanResult {
  return runScan(dir, { kind: "unpushed", revs }, timeoutMs);
}

const WORDING: Wording = {
  found: "push しようとしているコミットに、秘密らしき文字列があります",
  fix: "値を取り除いたコミットに直してから push してください（履歴から消す必要があるかはユーザーに確認してください）。",
  subject: "push するコミット",
  ask: "この push はユーザーに実行を依頼してください。",
};

const CHAINED_MESSAGE =
  "BLOCKED: 他のコマンドの後ろにつないだ git push は、push するコミットを実行前に確認できません\n" +
  "  コミットなどを先に別の呼び出しで済ませてから、git push だけを単独で呼んでください。";

/** 検査する関数（テストで差し替える） */
type Scan = (dir: string, revs: string[]) => ScanResult;

/**
 * push する対象を検査する
 *
 * 対象を解釈できないとき（手元に無い名前など）は、手元のまだリモートに無いコミットすべてを見る。
 */
function scanPush(scan: Scan, dir: string, revs: string[]): ScanResult {
  const first = scan(dir, revs);
  return first.kind === "failed" && revs !== ALL_LOCAL ? scan(dir, ALL_LOCAL) : first;
}

/**
 * stdin の生 JSON から exit code を決める
 *
 * 入力を読めないとき・git のリポジトリの外のときは通す。
 */
export function decide(raw: string, scan: Scan = scanUnpushed): Verdict {
  try {
    const data = parseStdin<ToolUseInput>(raw);
    if (data.tool_name !== "Bash") return { code: 0 };
    const push = findGitPush(data.tool_input?.command ?? "");
    if (!push) return { code: 0 };
    if (push.chained) return { code: 2, message: CHAINED_MESSAGE };
    const cwd = data.cwd ?? process.cwd();
    return verdict(scanPush(scan, push.dir ? path.resolve(cwd, push.dir) : cwd, push.revs), WORDING);
  } catch {
    return { code: 0 };
  }
}

async function main(): Promise<void> {
  let raw = "";
  try {
    raw = await readStdin();
  } catch {
    process.exit(0);
  }
  const { code, message } = decide(raw);
  if (message) console.error(message);
  process.exit(code);
}

if (isEntry(import.meta.url)) main();
