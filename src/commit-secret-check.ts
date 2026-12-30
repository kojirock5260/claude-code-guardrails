/**
 * PreToolUse(Bash): commit の前に、stage 済みの変更の秘密を gitleaks で検出する
 *
 * Claude が `git commit` を実行しようとしたら、stage 済みの変更（`git diff --staged`）を gitleaks に検査させる。
 * 秘密らしき文字列があれば commit を止める。メッセージにはルール名とファイルだけを出し、値は出さない。
 *
 * push の前にも同じ検査がある（push-secret-check）が、そこで見つかるときには秘密がコミットに入っていて、
 * 履歴の書き換えが要る。commit の前なら、値を取り除いて stage し直すだけで済む。
 *
 * 見られるのは、この hook が動く時点（コマンドの実行前）に stage されている変更だけ。次の形は、何がコミットに
 * 入るかを実行前に確認できないので止めて、git add を先に済ませてから git commit を単独で呼ぶよう案内する。
 *   - 他のコマンドの後ろにつないだ commit（`git add . && git commit`）
 *   - stage していない変更も含める commit（`-a`・`--include`・`--only`・パスの指定など）
 *
 * merge の途中（競合を解消する commit）は、相手側のコミットから入ってくる変更も stage されている。
 * stage 済みの内容が相手側のコミットと同じファイルは、相手側から来ただけなので対象から外す
 * （push の検査が、リモートにあるコミットを見ないのと同じ）。競合を解消したファイルは見る。
 *
 * gitleaks が無い・検査を終えられないときは止め、commit をユーザーに頼むよう案内する。
 * git のリポジトリの外など、commit 自体が成り立たないときは通す。gitleaks の呼び方は lib/gitleaks.ts。
 */
import { execFileSync } from "node:child_process";
import * as path from "node:path";
import { isEntry } from "./lib/entry.ts";
import { runScan, type ScanResult, type Verdict, verdict, type Wording } from "./lib/gitleaks.ts";
import { findGitCalls } from "./lib/shell.ts";
import { parseStdin, readStdin } from "./lib/stdin.ts";
import type { ToolUseInput } from "./lib/types.ts";

/** この hook が止めるもの（セッション開始時の案内に載せる） */
export const SUMMARY =
  "秘密らしき文字列を stage している git commit（gitleaks で確認する。gitleaks が無い・確認を終えられないときも止まるので、その commit はユーザーに頼む）";
export const UNCONFIRMED_SUMMARY =
  "他のコマンドの後ろにつないだ git commit と、stage していない変更も含める git commit（`git add . && git commit`・`git commit -a`・パスの指定など。commit する変更を実行前に確認できないので、git add を先に別の呼び出しで済ませてから、git commit を単独で呼ぶ）";

/** 短いオプションのうち、値を取るもの（`-m msg`・`-mmsg`） */
const SHORT_WITH_VALUE = new Set(["m", "F", "C", "c", "t"]);
/** 短いオプションのうち、値を後ろに続けて書くもの（`-Skeyid`・`-uno`）。次の語は取らない */
const SHORT_WITH_ATTACHED_VALUE = new Set(["S", "u"]);
/** 短いオプションのうち、stage していない変更もコミットに含めるもの */
const SHORT_UNSTAGED = new Set(["a", "i", "o", "p"]);

/** 長いオプションのうち、次の語を値に取るもの（`--message msg`。`--message=msg` は1語） */
const LONG_WITH_VALUE = [
  "--message",
  "--file",
  "--reuse-message",
  "--reedit-message",
  "--fixup",
  "--squash",
  "--author",
  "--date",
  "--template",
  "--cleanup",
  "--trailer",
];
/** 長いオプションのうち、stage していない変更もコミットに含めるもの */
const LONG_UNSTAGED = ["--all", "--include", "--only", "--patch", "--interactive", "--pathspec-from-file"];

/** git は長いオプションを、先頭の一部だけでも受け付ける（`--amen` は `--amend`）。name が options のどれかの先頭か */
const abbreviates = (name: string, options: string[]): boolean => options.some((o) => o.startsWith(name));

/**
 * `git commit` の引数が、stage していない変更もコミットに含める形か
 *
 * -a / --all（追跡しているファイルの変更すべて）、--include / --only とパスの指定（そのパスの今の内容）、
 * --patch / --interactive（その場で選ぶ）。読み切れない語（変数の展開など）は、パスの指定として数える。
 */
export function includesUnstaged(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") return i + 1 < args.length; // -- の後ろはすべてパス
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq === -1 ? a : a.slice(0, eq);
      if (abbreviates(name, LONG_UNSTAGED)) return true;
      if (eq === -1 && abbreviates(name, LONG_WITH_VALUE)) i++;
    } else if (a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        if (SHORT_UNSTAGED.has(a[j])) return true;
        if (SHORT_WITH_ATTACHED_VALUE.has(a[j])) break;
        if (SHORT_WITH_VALUE.has(a[j])) {
          if (j === a.length - 1) i++; // 値は次の語
          break;
        }
      }
    } else {
      return true; // パスの指定
    }
  }
  return false;
}

/** コマンドの中の git commit */
export interface GitCommit {
  /** `-C dir` で指定された作業ディレクトリ */
  dir?: string;
  /** 同じ呼び出しの中で、この commit より前に他のコマンドがある */
  chained: boolean;
  /** stage していない変更もコミットに含める形 */
  unstaged: boolean;
}

/**
 * コマンドの中の `git commit` を探す
 *
 * 複数あれば、実行前に確認できない形（他のコマンドの後ろ・stage していない変更も含める）のものを優先して返す。
 * 無ければ null。
 */
export function findGitCommit(command: string): GitCommit | null {
  const commits = findGitCalls(command, "commit").map((c) => ({
    dir: c.dir,
    chained: c.chained,
    unstaged: includesUnstaged(c.rest),
  }));
  return commits.find((c) => c.chained || c.unstaged) ?? commits[0] ?? null;
}

/**
 * 見つかったもののうち、相手側から来ただけのファイルのものを外す
 *
 * incoming は、そのファイルが相手側から来ただけかを答える関数。1つも残らなければ、秘密なしにする。
 */
export function dropIncoming(result: ScanResult, incoming: (file: string) => boolean): ScanResult {
  if (result.kind !== "leaks") return result;
  const answers = new Map<string, boolean>();
  const findings = result.findings.filter((f) => {
    if (!answers.has(f.file)) answers.set(f.file, incoming(f.file));
    return !answers.get(f.file);
  });
  return findings.length > 0 ? { kind: "leaks", findings } : { kind: "clean" };
}

/**
 * merge の途中で、stage 済みの file の内容が、相手側のコミット（MERGE_HEAD）と同じか
 *
 * merge の途中でないとき・どちらかに file が無いときは false（対象から外さない）。
 */
function sameAsTheirs(dir: string, file: string): boolean {
  try {
    const out = execFileSync("git", ["-C", dir, "rev-parse", `MERGE_HEAD:${file}`, `:0:${file}`], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const [theirs, staged] = out.trim().split("\n");
    return theirs !== undefined && theirs === staged;
  } catch {
    return false;
  }
}

/** dir のリポジトリの、stage 済みの変更を検査する */
export function scanStaged(dir: string, timeoutMs?: number): ScanResult {
  return dropIncoming(runScan(dir, { kind: "staged" }, timeoutMs), (file) => sameAsTheirs(dir, file));
}

const WORDING: Wording = {
  found: "commit しようとしている変更に、秘密らしき文字列があります",
  fix: "値を取り除いて stage し直してから commit してください。",
  subject: "commit する変更",
  ask: "この commit はユーザーに実行を依頼してください。",
};

const CHAINED_MESSAGE =
  "BLOCKED: 他のコマンドの後ろにつないだ git commit は、commit する変更を実行前に確認できません\n" +
  "  git add などを先に別の呼び出しで済ませてから、git commit だけを単独で呼んでください。";

const UNSTAGED_MESSAGE =
  "BLOCKED: stage していない変更も含める git commit（-a・パスの指定など）は、commit する変更を実行前に確認できません\n" +
  "  git add で stage してから、-a やパスを付けずに git commit を呼んでください。";

/** 検査する関数（テストで差し替える） */
type Scan = (dir: string) => ScanResult;

/**
 * stdin の生 JSON から exit code を決める
 *
 * 入力を読めないとき・git のリポジトリの外のときは通す。
 */
export function decide(raw: string, scan: Scan = scanStaged): Verdict {
  try {
    const data = parseStdin<ToolUseInput>(raw);
    if (data.tool_name !== "Bash") return { code: 0 };
    const commit = findGitCommit(data.tool_input?.command ?? "");
    if (!commit) return { code: 0 };
    if (commit.chained) return { code: 2, message: CHAINED_MESSAGE };
    if (commit.unstaged) return { code: 2, message: UNSTAGED_MESSAGE };
    const cwd = data.cwd ?? process.cwd();
    return verdict(scan(commit.dir ? path.resolve(cwd, commit.dir) : cwd), WORDING);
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
