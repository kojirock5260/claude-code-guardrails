import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Finding, ScanResult } from "./lib/gitleaks.ts";
import { decide, findGitPush, pushedRevs, scanUnpushed } from "./push-secret-check.ts";

// 見本のトークンは文字列連結で組み立てる（このファイル自身が検出に引っかからないため）。
// gitleaks は EXAMPLE で終わる AWS のキーを見本として見逃すので、そうでない形にする
const join = (...parts: string[]): string => parts.join("");
const AWS_KEY = join("AKIA", "Z7Q2M4X6", "N3P5R7T2");

// gitleaks の既定のルールのまま、d.ts だけを検査から外す設定
const GITLEAKS_TOML_ALLOW_D = "[extend]\nuseDefault = true\n\n[allowlist]\npaths = ['''^d\\.ts$''']\n";

/** この環境に gitleaks があるか（無ければ、実物を使うテストは飛ばす） */
const HAS_GITLEAKS = spawnSync("gitleaks", ["version"], { stdio: "ignore" }).status === 0;

const input = (command: string, cwd = "/tmp", tool_name = "Bash") =>
  JSON.stringify({ tool_name, tool_input: { command }, cwd });

describe("findGitPush", () => {
  const alone = { revs: ["HEAD"], chained: false };

  it("git push を見つける（前置き・グローバルオプション・-C の指定も）", () => {
    expect(findGitPush("git push")).toEqual(alone);
    expect(findGitPush("git push origin main")).toEqual({ revs: ["main"], chained: false });
    expect(findGitPush("git -c a=b push -u origin feat")).toEqual({ revs: ["feat"], chained: false });
    expect(findGitPush("git --no-pager push")).toEqual(alone);
    expect(findGitPush("git -C sub push")).toEqual({ ...alone, dir: "sub" });
    expect(findGitPush("/usr/bin/git push")).toEqual(alone);
    expect(findGitPush("sudo git push")).toEqual(alone);
    expect(findGitPush("timeout 60 git push origin main")).toEqual({ revs: ["main"], chained: false });
    expect(findGitPush("git push origin main 2>&1 | tail -3")).toEqual({ revs: ["main"], chained: false });
  });

  it("他のコマンドの後ろにつないだ push は chained", () => {
    for (const command of [
      "npm test && git push",
      "git add . && git commit -m x\ngit push",
      "cd sub; git push",
      "git push origin a && git push origin b",
      "(git commit -m x && git push)",
      'bash -c "git push"',
      "if npm test; then git push; fi",
      "git tag -l | xargs git push origin",
    ]) {
      expect(findGitPush(command)?.chained).toBe(true);
    }
  });

  it("push の後ろのコマンドや、push の引数を作る $( ) は chained にしない", () => {
    expect(findGitPush("git push -u origin feat\ngh pr create --fill")?.chained).toBe(false);
    expect(findGitPush('git push origin "$(git branch --show-current)"')?.chained).toBe(false);
  });

  it("push 以外の git や、引数の中の push には当てない", () => {
    expect(findGitPush("git status")).toBeNull();
    expect(findGitPush("git log --grep push")).toBeNull();
    expect(findGitPush('git commit -m "push later"')).toBeNull();
    expect(findGitPush('git add . && git commit -m "git push は単独で呼ぶ; git push"')).toBeNull();
    expect(findGitPush("git stash push")).toBeNull();
    expect(findGitPush("npm run push")).toBeNull();
    expect(findGitPush("")).toBeNull();
  });

  it("フラグが多くても時間がかからない", () => {
    const start = performance.now();
    findGitPush(`git ${"--no-pager ".repeat(10000)}log`);
    expect(performance.now() - start).toBeLessThan(100);
  });
});

describe("pushedRevs", () => {
  it("refspec が無ければ今のブランチ（HEAD）", () => {
    expect(pushedRevs([])).toEqual(["HEAD"]);
    expect(pushedRevs(["-u", "origin"])).toEqual(["HEAD"]);
    expect(pushedRevs(["--follow-tags"])).toEqual(["HEAD"]);
  });

  it("refspec は : の左（手元の側）を見る", () => {
    expect(pushedRevs(["origin", "feat"])).toEqual(["feat"]);
    expect(pushedRevs(["-u", "origin", "feat", "v1:release"])).toEqual(["feat", "v1"]);
    expect(pushedRevs(["origin", "+HEAD~1:main"])).toEqual(["HEAD~1"]);
    expect(pushedRevs(["origin", "tag", "v1.0"])).toEqual(["refs/tags/v1.0"]);
    expect(pushedRevs(["-o", "ci.skip", "origin", "feat"])).toEqual(["feat"]);
  });

  it("--all / --tags はブランチ・タグすべて。:branch（削除）は送るコミットが無い", () => {
    expect(pushedRevs(["--all"])).toEqual(["--branches"]);
    expect(pushedRevs(["origin", "--tags"])).toEqual(["--tags"]);
    expect(pushedRevs(["origin", ":old"])).toEqual(["HEAD"]);
  });

  it("絞れないときは、手元のまだリモートに無いコミットすべて", () => {
    const all = ["HEAD", "--branches", "--tags"];
    expect(pushedRevs(["origin", "$()"])).toEqual(all);
    expect(pushedRevs(["origin", "$BRANCH"])).toEqual(all);
    expect(pushedRevs(["origin", "refs/heads/*:refs/heads/*"])).toEqual(all);
    expect(pushedRevs(["--repo=origin", "feat"])).toEqual(all);
  });
});

describe("decide", () => {
  const finding: Finding = { rule: "aws-access-token", file: "config.ts", line: 3, commit: "0123456" };
  const leaks: ScanResult = { kind: "leaks", findings: [finding] };
  const clean: ScanResult = { kind: "clean" };
  const never = (): ScanResult => {
    throw new Error("呼ばれないはず");
  };

  it("push するコミットに秘密があれば止め、ルール名・ファイル・行を伝える", () => {
    const r = decide(input("git push origin main"), () => leaks);
    expect(r.code).toBe(2);
    expect(r.message).toContain("config.ts:3");
    expect(r.message).toContain("aws-access-token");
    expect(r.message).toContain("ユーザーに確認");
  });

  it("見つかったものが多いときは、先頭の10件と残りの件数を出す", () => {
    const many: ScanResult = {
      kind: "leaks",
      findings: Array.from({ length: 13 }, (_, i) => ({ ...finding, line: i + 1 })),
    };
    const r = decide(input("git push"), () => many);
    expect(r.message).toContain("config.ts:10 ");
    expect(r.message).not.toContain("config.ts:11 ");
    expect(r.message).toContain("ほか 3 件");
  });

  it("秘密が無ければ通す", () => {
    expect(decide(input("git push"), () => clean).code).toBe(0);
  });

  it("push でないコマンドや Bash 以外のツールでは、検査せずに通す", () => {
    expect(decide(input("git status"), never).code).toBe(0);
    expect(decide(input("git push", "/tmp", "Read"), never).code).toBe(0);
  });

  it("他のコマンドの後ろにつないだ push は、検査せずに止め、単独で呼ぶよう案内する", () => {
    const r = decide(input("git add . && git commit -m x && git push"), never);
    expect(r.code).toBe(2);
    expect(r.message).toContain("単独で");
  });

  it("push する対象を、検査する関数に渡す", () => {
    let seen: string[] = [];
    decide(input("git push origin feat"), (_dir, revs) => {
      seen = revs;
      return clean;
    });
    expect(seen).toEqual(["feat"]);
  });

  it("対象を解釈できないときは、手元のまだリモートに無いコミットすべてを見る", () => {
    const calls: string[][] = [];
    const r = decide(input("git push origin typo"), (_dir, revs) => {
      calls.push(revs);
      return revs[0] === "typo" ? { kind: "failed", detail: "unknown revision" } : leaks;
    });
    expect(calls).toEqual([["typo"], ["HEAD", "--branches", "--tags"]]);
    expect(r.code).toBe(2);
  });

  it("-C の指定は作業ディレクトリからの相対で解決する", () => {
    let seen = "";
    decide(input("git -C sub push", "/work"), (dir) => {
      seen = dir;
      return clean;
    });
    expect(seen).toBe("/work/sub");
  });

  it("git のリポジトリの外・入力が壊れているときは通す", () => {
    expect(decide(input("git push"), () => ({ kind: "no-repo" })).code).toBe(0);
    expect(decide("{ not json", never).code).toBe(0);
  });

  it("gitleaks が無いときは止め、入れてもらうことと、push をユーザーに頼むことを案内する", () => {
    const calls: string[][] = [];
    const r = decide(input("git push origin feat"), (_dir, revs) => {
      calls.push(revs);
      return { kind: "missing" };
    });
    expect(r.code).toBe(2);
    expect(r.message).toContain("gitleaks が見つからず");
    expect(r.message).toContain("ユーザーに実行を依頼");
    expect(calls).toHaveLength(1);
  });

  it("時間内に終わらないときは、やり直さずに止める", () => {
    const calls: string[][] = [];
    const r = decide(input("git push origin feat"), (_dir, revs) => {
      calls.push(revs);
      return { kind: "timeout" };
    });
    expect(r.code).toBe(2);
    expect(r.message).toContain("時間内に終わらず");
    expect(calls).toHaveLength(1);
  });

  it("検査を終えられないときは止め、理由を伝える", () => {
    const r = decide(input("git push"), () => ({ kind: "failed", detail: "unknown command git" }));
    expect(r.code).toBe(2);
    expect(r.message).toContain("error: unknown command git");
    expect(r.message).toContain("ユーザーに実行を依頼");
  });
});

describe("scanUnpushed: 実際の git リポジトリ", () => {
  let base: string;
  let repo: string;
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });

  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "push-secret-"));
    const remote = path.join(base, "remote.git");
    repo = path.join(base, "repo");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
    git("remote", "add", "origin", remote);
    fs.writeFileSync(path.join(repo, "a.ts"), "export const a = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "init");
    git("push", "-q", "origin", "HEAD:main");
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("git のリポジトリの外では no-repo（gitleaks が無くても通す）", () => {
    expect(scanUnpushed(base, ["HEAD"])).toEqual({ kind: "no-repo" });
    expect(decide(input("git push", base)).code).toBe(0);
  });

  it.skipIf(HAS_GITLEAKS)("gitleaks が無い環境では missing になり、push を止める", () => {
    expect(scanUnpushed(repo, ["HEAD"])).toEqual({ kind: "missing" });
    expect(decide(input("git push", repo)).code).toBe(2);
  });

  describe.skipIf(!HAS_GITLEAKS)("gitleaks がある環境", () => {
    it("リモートにあるコミットは見ず、まだ push していないコミットの秘密で止める", () => {
      expect(decide(input("git push", repo)).code).toBe(0);
      fs.writeFileSync(path.join(repo, "config.ts"), `export const key = "${AWS_KEY}";\n`);
      git("add", ".");
      git("commit", "-q", "-m", "add config");
      const r = decide(input("git push", repo));
      expect(r.code).toBe(2);
      expect(r.message).toContain("config.ts:1");
      expect(r.message).not.toContain(AWS_KEY);
    });

    it("今いるブランチと違うブランチを push するときは、push するブランチのコミットを見る", () => {
      git("checkout", "-q", "-b", "clean", "origin/main");
      expect(decide(input("git push origin clean", repo)).code).toBe(0);
      expect(decide(input("git push origin main", repo)).code).toBe(2);
      expect(decide(input("git push --all", repo)).code).toBe(2);
      git("checkout", "-q", "main");
    });

    it("手元に無い名前を push しようとしても、まだリモートに無いコミットすべてを見て止める", () => {
      expect(decide(input("git push origin typo", repo)).code).toBe(2);
    });

    it("行末に gitleaks:allow を付けた行は止めない", () => {
      git("checkout", "-q", "-b", "allow", "origin/main");
      fs.writeFileSync(path.join(repo, "b.ts"), `export const key = "${AWS_KEY}"; // gitleaks:allow\n`);
      git("add", ".");
      git("commit", "-q", "-m", "add b");
      expect(decide(input("git push origin allow", repo)).code).toBe(0);
      git("checkout", "-q", "main");
    });

    it("リポジトリの .gitleaksignore に登録したものは止めない", () => {
      git("checkout", "-q", "-b", "ignore", "origin/main");
      fs.writeFileSync(path.join(repo, "d.ts"), `export const key = "${AWS_KEY}";\n`);
      git("add", ".");
      git("commit", "-q", "-m", "add d");
      expect(decide(input("git push origin ignore", repo)).code).toBe(2);
      const sha = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf-8" }).trim();
      fs.writeFileSync(path.join(repo, ".gitleaksignore"), `${sha}:d.ts:aws-access-token:1\n`);
      expect(decide(input("git push origin ignore", repo)).code).toBe(0);
      fs.rmSync(path.join(repo, ".gitleaksignore"));
    });

    it("リポジトリの .gitleaks.toml で除外したパスは止めない", () => {
      fs.writeFileSync(path.join(repo, ".gitleaks.toml"), GITLEAKS_TOML_ALLOW_D);
      expect(decide(input("git push origin ignore", repo)).code).toBe(0);
      fs.rmSync(path.join(repo, ".gitleaks.toml"));
      git("checkout", "-q", "main");
    });

    it("git worktree の中からの push も検査する", () => {
      const wt = path.join(base, "wt");
      git("worktree", "add", "-q", "-b", "wt-branch", wt, "origin/main");
      expect(decide(input("git push origin wt-branch", wt)).code).toBe(0);
      fs.writeFileSync(path.join(wt, "e.ts"), `export const key = "${AWS_KEY}";\n`);
      execFileSync("git", ["-C", wt, "add", "."], { stdio: "ignore" });
      execFileSync("git", ["-C", wt, "commit", "-q", "-m", "add e"], { stdio: "ignore" });
      const r = decide(input("git push origin wt-branch", wt));
      expect(r.code).toBe(2);
      expect(r.message).toContain("e.ts:1");
    });

    it("秘密を消すコミットでは止めない", () => {
      git("checkout", "-q", "-b", "removal", "origin/main");
      fs.writeFileSync(path.join(repo, "c.ts"), `export const key = "${AWS_KEY}";\n`);
      git("add", ".");
      git("commit", "-q", "-m", "add c");
      git("push", "-q", "origin", "removal");
      fs.writeFileSync(path.join(repo, "c.ts"), "export const key = process.env.KEY;\n");
      git("commit", "-q", "-am", "remove key");
      expect(decide(input("git push origin removal", repo)).code).toBe(0);
      git("checkout", "-q", "main");
    });

    /** origin/main から2つのブランチを作り、同じ行を別々に変えて push し、mine に theirs を merge して競合させる */
    const conflict = (file: string, mine: string, theirs: string, theirsLine: string) => {
      for (const [branch, line] of [
        [theirs, theirsLine],
        [mine, "export const key = process.env.KEY;\n"],
      ]) {
        git("checkout", "-q", "-b", branch, "origin/main");
        fs.writeFileSync(path.join(repo, file), line);
        git("add", ".");
        git("commit", "-q", "-m", `add ${file}`);
        git("push", "-q", "origin", branch);
      }
      spawnSync("git", ["-C", repo, "merge", "-q", theirs], { stdio: "ignore" });
    };

    it("merge コミットは、競合の解消で書いた行を見る", () => {
      conflict("m.ts", "merge-mine", "merge-theirs", "export const key = readKey();\n");
      fs.writeFileSync(path.join(repo, "m.ts"), `export const key = "${AWS_KEY}";\n`);
      git("add", ".");
      git("commit", "-q", "--no-edit");
      const r = decide(input("git push origin merge-mine", repo));
      expect(r.code).toBe(2);
      expect(r.message).toContain("m.ts:1");
      git("checkout", "-q", "main");
    });

    it("merge コミットで、相手側（リモートにある）の行を残しただけなら止めない", () => {
      conflict("k.ts", "keep-mine", "keep-theirs", `export const key = "${AWS_KEY}";\n`);
      git("checkout", "--theirs", "k.ts");
      git("add", ".");
      git("commit", "-q", "--no-edit");
      expect(decide(input("git push origin keep-mine", repo)).code).toBe(0);
      git("checkout", "-q", "main");
    });

    it("時間内に終わらなければ timeout", () => {
      expect(scanUnpushed(repo, ["HEAD"], 1)).toEqual({ kind: "timeout" });
    });
  });
});
