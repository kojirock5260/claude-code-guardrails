import { describe, expect, it } from "vitest";
import {
  type Finding,
  gitleaksArgs,
  interpret,
  LEAK_EXIT_CODE,
  parseReport,
  runScan,
  type ScanResult,
  verdict,
  type Wording,
} from "./gitleaks.ts";

// 見本のトークンは文字列連結で組み立てる（このファイル自身が検出に引っかからないため）
const AWS_KEY = ["AKIA", "Z7Q2M4X6", "N3P5R7T2"].join("");

describe("gitleaksArgs", () => {
  const args = gitleaksArgs("/repo", "/work/report.json", { kind: "unpushed", revs: ["feat", "v1"] });
  const staged = gitleaksArgs("/repo", "/work/report.json", { kind: "staged" });

  it("push の前は、対象のうち、まだリモートに無いコミットを検査させる", () => {
    expect(args[0]).toBe("git");
    expect(args).toContain("--log-opts=--remerge-diff feat v1 --not --remotes --");
    expect(args).not.toContain("--staged");
    expect(args.at(-1)).toBe("/repo");
  });

  it("commit の前は、stage 済みの変更を検査させる", () => {
    expect(staged[0]).toBe("git");
    expect(staged).toContain("--pre-commit");
    expect(staged).toContain("--staged");
    expect(staged.some((a) => a.startsWith("--log-opts"))).toBe(false);
    expect(staged.at(-1)).toBe("/repo");
  });

  it("値を伏せ、秘密を見つけたときの終了コードをエラーと分ける", () => {
    expect(args).toContain("--redact");
    expect(args).toContain(`--exit-code=${LEAK_EXIT_CODE}`);
    expect(args).toContain("--report-path=/work/report.json");
    expect(LEAK_EXIT_CODE).not.toBe(1);
  });

  it("リポジトリの設定と除外設定を、どちらの検査でも gitleaks にそのまま読ませる", () => {
    for (const a of [args, staged]) {
      expect(a).not.toContain("--ignore-gitleaks-allow");
      expect(a.some((x) => x.startsWith("--config") || x.startsWith("--gitleaks-ignore-path"))).toBe(false);
    }
  });
});

describe("parseReport", () => {
  it("ルール名・ファイル・行・コミットの先頭だけを取り出し、値は取り込まない", () => {
    const report = JSON.stringify([
      {
        RuleID: "aws-access-token",
        File: "config.ts",
        StartLine: 3,
        Commit: "0123456789abcdef",
        Secret: AWS_KEY,
        Match: `key = "${AWS_KEY}"`,
      },
    ]);
    const findings = parseReport(report);
    expect(findings).toEqual([{ rule: "aws-access-token", file: "config.ts", line: 3, commit: "0123456" }]);
    expect(JSON.stringify(findings)).not.toContain(AWS_KEY);
  });

  it("stage 済みの変更の検査では、コミットが空になる", () => {
    const report = JSON.stringify([{ RuleID: "github-pat", File: "a.ts", StartLine: 2, Commit: "" }]);
    expect(parseReport(report)).toEqual([{ rule: "github-pat", file: "a.ts", line: 2, commit: "" }]);
  });

  it("配列でないレポートは例外", () => {
    expect(() => parseReport("{}")).toThrow();
    expect(() => parseReport("")).toThrow();
  });
});

describe("interpret", () => {
  const report = JSON.stringify([{ RuleID: "github-pat", File: "a.ts", StartLine: 1, Commit: "abcdef0123" }]);
  const run = (over: Partial<Parameters<typeof interpret>[0]>) =>
    interpret({ status: 0, report: "", stderr: "", ...over });

  it("終了コード 0 は秘密なし", () => {
    expect(run({})).toEqual({ kind: "clean" });
  });

  it("秘密を見つけた終了コードなら、レポートの中身を返す", () => {
    expect(run({ status: LEAK_EXIT_CODE, report })).toEqual({
      kind: "leaks",
      findings: [{ rule: "github-pat", file: "a.ts", line: 1, commit: "abcdef0" }],
    });
  });

  it("秘密を見つけたのにレポートを読めないときは、検査を終えられなかった扱い（通さない）", () => {
    expect(run({ status: LEAK_EXIT_CODE, report: "" }).kind).toBe("failed");
    expect(run({ status: LEAK_EXIT_CODE, report: "[]" }).kind).toBe("failed");
  });

  it("起動できなければ missing、打ち切られたら timeout", () => {
    expect(run({ status: null, errorCode: "ENOENT" })).toEqual({ kind: "missing" });
    expect(run({ status: null, errorCode: "ETIMEDOUT" })).toEqual({ kind: "timeout" });
  });

  it("終了コード 0 でも、stderr にエラーが出ていたら failed（git が対象を解釈できないとき）", () => {
    expect(
      run({
        status: 0,
        stderr: "2:36AM ERR [git] fatal: bad revision 'typo'\n2:36AM ERR error=\"stderr is not empty\"\n",
      }),
    ).toEqual({
      kind: "failed",
      detail: "[git] fatal: bad revision 'typo'",
    });
  });

  it("それ以外の終了コードは failed。stderr の最初の行を理由にする", () => {
    expect(run({ status: 1, stderr: "\n2:36AM FTL unknown command\nmore" })).toEqual({
      kind: "failed",
      detail: "unknown command",
    });
    expect(run({ status: 126 })).toEqual({
      kind: "failed",
      detail: "gitleaks が終了コード 126 で終わりました",
    });
  });
});

describe("runScan", () => {
  it("レポートの置き場所を作れないときは failed（通さない）", () => {
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = "/nonexistent-claude-code-guardrails-test";
    try {
      expect(runScan(process.cwd(), { kind: "staged" }).kind).toBe("failed");
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
  });
});

describe("verdict", () => {
  const w: Wording = {
    found: "commit しようとしている変更に、秘密らしき文字列があります",
    fix: "値を取り除いてください。",
    subject: "commit する変更",
    ask: "この commit はユーザーに実行を依頼してください。",
  };
  const finding: Finding = { rule: "aws-access-token", file: "config.ts", line: 3, commit: "0123456" };

  it("秘密が無い・git のリポジトリの外なら通す", () => {
    expect(verdict({ kind: "clean" }, w)).toEqual({ code: 0 });
    expect(verdict({ kind: "no-repo" }, w)).toEqual({ code: 0 });
  });

  it("秘密があれば止め、ファイル・行・ルール名と、次にすることを伝える", () => {
    const r = verdict({ kind: "leaks", findings: [finding] }, w);
    expect(r.code).toBe(2);
    expect(r.message).toContain(
      "BLOCKED: commit しようとしている変更に、秘密らしき文字列があります（gitleaks）",
    );
    expect(r.message).toContain("  config.ts:3  aws-access-token（commit 0123456）");
    expect(r.message).toContain("値を取り除いてください。");
    expect(r.message).toContain("自分で足さず、ユーザーに確認");
  });

  it("コミットが空（stage 済みの変更）なら、コミットを書かない", () => {
    const r = verdict({ kind: "leaks", findings: [{ ...finding, commit: "" }] }, w);
    expect(r.message).toContain("  config.ts:3  aws-access-token\n");
    expect(r.message).not.toContain("（commit");
  });

  it("見つかったものが多いときは、先頭の10件と残りの件数を出す", () => {
    const many: ScanResult = {
      kind: "leaks",
      findings: Array.from({ length: 13 }, (_, i) => ({ ...finding, line: i + 1 })),
    };
    const r = verdict(many, w);
    expect(r.message).toContain("config.ts:10 ");
    expect(r.message).not.toContain("config.ts:11 ");
    expect(r.message).toContain("ほか 3 件");
  });

  it("確認できなかったとき（gitleaks が無い・時間切れ・終えられない）は止め、ユーザーに頼むよう伝える", () => {
    const missing = verdict({ kind: "missing" }, w);
    expect(missing.code).toBe(2);
    expect(missing.message).toContain(
      "gitleaks が見つからず、commit する変更に秘密が含まれていないか確認できません",
    );
    expect(missing.message).toContain("gitleaks を入れてもらう");
    const timeout = verdict({ kind: "timeout" }, w);
    expect(timeout.code).toBe(2);
    expect(timeout.message).toContain("時間内に終わらず");
    const failed = verdict({ kind: "failed", detail: "unknown command git" }, w);
    expect(failed.code).toBe(2);
    expect(failed.message).toContain("error: unknown command git");
    for (const r of [missing, timeout, failed])
      expect(r.message).toContain("この commit はユーザーに実行を依頼");
  });
});
