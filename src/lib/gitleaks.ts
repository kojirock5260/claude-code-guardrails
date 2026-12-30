/**
 * gitleaks を呼んで、秘密らしき文字列が無いかを検査する
 *
 * commit-secret-check（commit の前に、stage 済みの変更を見る）と push-secret-check（push の前に、まだリモートに
 * 無いコミットを見る）が使う。何を秘密とみなすかは gitleaks の既定のルール。追加された行だけが対象になる。
 * 結果にはルール名とファイルだけを持ち、値は持たない。
 *
 * gitleaks には、リポジトリの一番上のディレクトリを検査させる。リポジトリの gitleaks の設定（`.gitleaks.toml`）と
 * 除外設定（`.gitleaksignore`、行末の `gitleaks:allow`）は、gitleaks がそのまま読む。誤検知として登録済みのものは止めない。
 */
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

/** gitleaks を起動できるか（無いことを、session-context がセッションの開始時に知らせる） */
export function hasGitleaks(): boolean {
  const r = spawnSync("gitleaks", ["version"], { stdio: "ignore", timeout: 5000 });
  return r.status === 0;
}

/** gitleaks が見つけたもの（値は持たない） */
export interface Finding {
  rule: string;
  file: string;
  line: number;
  /** コミットの先頭7文字。stage 済みの変更では空 */
  commit: string;
}

/** 検査の結果 */
export type ScanResult =
  | { kind: "clean" }
  | { kind: "leaks"; findings: Finding[] }
  /** git のリポジトリではない（commit も push も成り立たない） */
  | { kind: "no-repo" }
  /** gitleaks が入っていない */
  | { kind: "missing" }
  /** 時間内に終わらなかった */
  | { kind: "timeout" }
  /** 検査を終えられなかった（対象を解釈できない・gitleaks が古い等） */
  | { kind: "failed"; detail: string };

/** 検査する対象 */
export type ScanTarget =
  /** revs から辿れるコミットのうち、まだリモートに無いもの */
  | { kind: "unpushed"; revs: string[] }
  /** stage 済みの変更 */
  | { kind: "staged" };

/** 秘密を見つけたときの gitleaks の終了コード。エラーのときの 1 と区別するために変える */
export const LEAK_EXIT_CODE = 3;

/** レポートのファイル名（一時ディレクトリに置く） */
const REPORT_FILE = "report.json";

/**
 * gitleaks に渡す引数
 *
 * レポートはファイルに書かせる（標準出力に書く `-` は 8.21.3 からで、それより前の版でも動くように）。
 *
 * `git log -p` は、そのままだと merge コミットの差分を出さない。`--remerge-diff`（git 2.36 から）を付けて、
 * merge の結果に手で加えた行（競合の解消など）も検査させる。相手側から来ただけの行は、差分に出ない。
 */
export function gitleaksArgs(repoDir: string, reportPath: string, target: ScanTarget): string[] {
  return [
    "git",
    "--no-banner",
    "--no-color",
    "--log-level=error",
    "--redact",
    `--exit-code=${LEAK_EXIT_CODE}`,
    "--report-format=json",
    `--report-path=${reportPath}`,
    ...(target.kind === "staged"
      ? ["--pre-commit", "--staged"]
      : [`--log-opts=${["--remerge-diff", ...target.revs, "--not", "--remotes", "--"].join(" ")}`]),
    repoDir,
  ];
}

/** gitleaks の JSON レポートを読む。値（Secret / Match）は取り込まない */
export function parseReport(json: string): Finding[] {
  const data: unknown = JSON.parse(json);
  if (!Array.isArray(data)) throw new Error("gitleaks のレポートが配列ではありません");
  return data.map((item) => {
    const f = item as Record<string, unknown>;
    return {
      rule: String(f.RuleID ?? ""),
      file: String(f.File ?? ""),
      line: Number(f.StartLine ?? 0),
      commit: String(f.Commit ?? "").slice(0, 7),
    };
  });
}

/** gitleaks を1回動かした結果 */
export interface GitleaksRun {
  /** 終了コード。起動できなかった・打ち切られたときは null */
  status: number | null;
  /** 起動できなかった・打ち切られたときのエラーコード（ENOENT / ETIMEDOUT） */
  errorCode?: string;
  /** レポートのファイルの中身（書かれなかったときは空） */
  report: string;
  stderr: string;
}

/** stderr の最初の行から、時刻とレベル（`2:36AM ERR `）を除いたもの。無ければ空 */
function firstError(stderr: string): string {
  const line = stderr.split("\n").find((l) => l.trim() !== "") ?? "";
  return line
    .trim()
    .replace(/^\S+ (?:ERR|FTL) /, "")
    .slice(0, 200);
}

/**
 * gitleaks の終わり方から、検査の結果を決める
 *
 * git が対象を解釈できないとき（手元に無い名前など）、gitleaks はエラーを stderr に出したうえで、
 * 終了コード 0 と空のレポートで終わる（8.30.1 で確認）。終了コードだけを見ると秘密なしに見えるので、
 * エラーだけを出させた stderr（--log-level=error）に何か出ていたら、検査を終えられなかった扱いにする。
 */
export function interpret(run: GitleaksRun): ScanResult {
  if (run.errorCode === "ENOENT") return { kind: "missing" };
  if (run.errorCode === "ETIMEDOUT") return { kind: "timeout" };
  const error = firstError(run.stderr);
  if (run.status === 0) return error === "" ? { kind: "clean" } : { kind: "failed", detail: error };
  if (run.status === LEAK_EXIT_CODE) {
    try {
      const findings = parseReport(run.report);
      if (findings.length > 0) return { kind: "leaks", findings };
    } catch {
      // 下の failed にまとめる
    }
    return { kind: "failed", detail: "gitleaks は秘密を見つけましたが、レポートを読めませんでした" };
  }
  return { kind: "failed", detail: error || `gitleaks が終了コード ${run.status} で終わりました` };
}

/** gitleaks の検査にかける時間の上限。Claude Code が hook を打ち切る（600 秒）より前に、止める側で終える */
const SCAN_TIMEOUT_MS = 120_000;

/**
 * gitleaks に検査させるディレクトリ（絶対パス）。git のリポジトリでなければ null
 *
 * リポジトリの一番上のディレクトリ。作業ツリーが無いとき（bare・.git の中）は .git の場所。
 */
function repoRoot(dir: string): string | null {
  for (const flag of ["--show-toplevel", "--absolute-git-dir"]) {
    try {
      const out = execFileSync("git", ["-C", dir, "rev-parse", flag], {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (out.trim()) return out.trim();
    } catch {
      // 次の調べ方へ
    }
  }
  return null;
}

/** dir のリポジトリの target を、gitleaks で検査する */
export function runScan(dir: string, target: ScanTarget, timeoutMs: number = SCAN_TIMEOUT_MS): ScanResult {
  const repoDir = repoRoot(dir);
  if (!repoDir) return { kind: "no-repo" };
  let workDir: string | undefined;
  try {
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-code-guardrails-"));
    const reportPath = path.join(workDir, REPORT_FILE);
    const r = spawnSync("gitleaks", gitleaksArgs(repoDir, reportPath, target), {
      cwd: repoDir,
      encoding: "utf-8",
      stdio: ["ignore", "ignore", "pipe"],
      timeout: timeoutMs,
    });
    let report = "";
    try {
      report = fs.readFileSync(reportPath, "utf-8");
    } catch {
      // レポートが書かれなかった（起動できなかった・途中で終わった）
    }
    return interpret({
      status: r.status,
      errorCode: (r.error as NodeJS.ErrnoException | undefined)?.code,
      report,
      stderr: r.stderr ?? "",
    });
  } catch (err) {
    // レポートの置き場所を作れない等。検査できていないので、秘密なしにはしない
    return { kind: "failed", detail: err instanceof Error ? err.message : String(err) };
  } finally {
    if (workDir) fs.rmSync(workDir, { recursive: true, force: true });
  }
}

/** hook の判定。code 2 は止める */
export interface Verdict {
  code: 0 | 2;
  message?: string;
}

/** 止めるときの文言のうち、commit と push で違うところ */
export interface Wording {
  /** 秘密が見つかったときの見出し */
  found: string;
  /** 秘密が見つかったときに、次にすること */
  fix: string;
  /** 確認できなかったもの（「push するコミット」など） */
  subject: string;
  /** 確認できなかったときに、次にすること */
  ask: string;
}

/** メッセージに並べる件数の上限 */
const MAX_LISTED = 10;

/** 秘密が見つかったときのメッセージ */
function leaksMessage(findings: Finding[], w: Wording): string {
  const lines = [`BLOCKED: ${w.found}（gitleaks）`];
  for (const f of findings.slice(0, MAX_LISTED)) {
    lines.push(`  ${f.file}:${f.line}  ${f.rule}${f.commit ? `（commit ${f.commit}）` : ""}`);
  }
  if (findings.length > MAX_LISTED) lines.push(`  ほか ${findings.length - MAX_LISTED} 件`);
  lines.push(
    `  ${w.fix}`,
    "  誤検知だと考えるときは、除外（gitleaks:allow・.gitleaksignore・.gitleaks.toml）を自分で足さず、ユーザーに確認してください。",
  );
  return lines.join("\n");
}

/**
 * 検査の結果から、通すか止めるかと、止めるときのメッセージを決める
 *
 * 秘密が見つかったときと、確認できなかったとき（gitleaks が無い・時間内に終わらない・検査を終えられない）は止める。
 */
export function verdict(result: ScanResult, w: Wording): Verdict {
  const unverified = `${w.subject}に秘密が含まれていないか確認できません`;
  const ask = `  ${w.ask}`;
  switch (result.kind) {
    case "clean":
    case "no-repo":
      return { code: 0 };
    case "leaks":
      return { code: 2, message: leaksMessage(result.findings, w) };
    case "missing":
      return {
        code: 2,
        message: [
          `BLOCKED: gitleaks が見つからず、${unverified}`,
          "  gitleaks を入れてもらうよう、ユーザーに伝えてください。",
          ask,
        ].join("\n"),
      };
    case "timeout":
      return {
        code: 2,
        message: [`BLOCKED: gitleaks の検査が時間内に終わらず、${unverified}`, ask].join("\n"),
      };
    case "failed":
      return {
        code: 2,
        message: [
          `BLOCKED: gitleaks が検査を終えられず、${unverified}`,
          `  error: ${result.detail}`,
          ask,
        ].join("\n"),
      };
  }
}
