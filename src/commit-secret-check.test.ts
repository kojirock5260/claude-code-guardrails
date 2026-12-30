import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decide, dropIncoming, findGitCommit, includesUnstaged, scanStaged } from "./commit-secret-check.ts";
import type { Finding, ScanResult } from "./lib/gitleaks.ts";

// 見本のトークンは文字列連結で組み立てる（このファイル自身が検出に引っかからないため）。
// gitleaks は EXAMPLE で終わる AWS のキーを見本として見逃すので、そうでない形にする
const AWS_KEY = ["AKIA", "Z7Q2M4X6", "N3P5R7T2"].join("");

// gitleaks の既定のルールのまま、d.ts だけを検査から外す設定
const GITLEAKS_TOML_ALLOW_D = "[extend]\nuseDefault = true\n\n[allowlist]\npaths = ['''^d\\.ts$''']\n";

/** この環境に gitleaks があるか（無ければ、実物を使うテストは飛ばす） */
const HAS_GITLEAKS = spawnSync("gitleaks", ["version"], { stdio: "ignore" }).status === 0;

const input = (command: string, cwd = "/tmp", tool_name = "Bash") =>
  JSON.stringify({ tool_name, tool_input: { command }, cwd });

describe("includesUnstaged", () => {
  it("stage 済みの変更だけをコミットする形は false", () => {
    for (const args of [
      [],
      ["-m", "msg"],
      ["-m", "fix: add -a flag"],
      ["-m", "-a"],
      ["-mmsg"],
      ["--message=a b"],
      ["--message", "src/a.ts"],
      ["--mess", "src/a.ts"],
      ["-F", "msg.txt"],
      ["-C", "HEAD"],
      ["--fixup", "HEAD~1"],
      ["--author", "A <a@example.com>", "-m", "x"],
      ["--amend", "--no-edit"],
      ["--allow-empty", "-m", "x"],
      ["-S", "-m", "x"],
      ["-Skeyid", "-m", "x"],
      ["-sm", "x"],
      ["-qnm", "x"],
      ["-uno", "-m", "x"],
      ["--no-verify", "--signoff", "-m", "x"],
      ["-m", "x", "--"],
    ]) {
      expect(includesUnstaged(args), args.join(" ")).toBe(false);
    }
  });

  it("stage していない変更も含める形は true", () => {
    for (const args of [
      ["-a", "-m", "x"],
      ["-am", "x"],
      ["-sam", "x"],
      ["--all", "-m", "x"],
      ["-m", "x", "-a"],
      ["-i", "a.ts", "-m", "x"],
      ["--include", "a.ts"],
      ["-o", "a.ts"],
      ["--only", "a.ts"],
      ["--onl", "a.ts"],
      ["-p"],
      ["--patch"],
      ["--interactive"],
      ["--pathspec-from-file=list.txt"],
      ["-m", "x", "src/a.ts"],
      ["src/a.ts", "-m", "x"],
      ["-m", "x", "--", "src/a.ts"],
      ["-m", "x", "$FILES"],
    ]) {
      expect(includesUnstaged(args), args.join(" ")).toBe(true);
    }
  });
});

describe("findGitCommit", () => {
  const plain = { chained: false, unstaged: false };

  it("git commit を見つける（前置き・グローバルオプション・-C の指定も）", () => {
    expect(findGitCommit("git commit -m x")).toEqual(plain);
    expect(findGitCommit("git commit")).toEqual(plain);
    expect(findGitCommit("git -c user.name=a commit -m x")).toEqual(plain);
    expect(findGitCommit("git -C sub commit -m x")).toEqual({ ...plain, dir: "sub" });
    expect(findGitCommit("/usr/bin/git commit --amend --no-edit")).toEqual(plain);
    expect(findGitCommit("git commit -m x 2>&1 | tail -3")).toEqual(plain);
  });

  it("メッセージを $( ) と heredoc で渡す commit は、単独の commit として読む", () => {
    const command =
      "git commit -m \"$(cat <<'EOF'\n件名\n\n本文 -a と git add . && git commit の話\nEOF\n)\"";
    expect(findGitCommit(command)).toEqual(plain);
  });

  it("他のコマンドの後ろにつないだ commit は chained", () => {
    for (const command of [
      "git add . && git commit -m x",
      "git add a.ts\ngit commit -m x",
      "cd sub; git commit -m x",
      "npm test && git commit -m x",
      "git commit -m a && git commit -m b",
      "(git add . && git commit -m x)",
      'bash -c "git commit -m x"',
    ]) {
      expect(findGitCommit(command)?.chained, command).toBe(true);
    }
  });

  it("commit の後ろのコマンドは chained にしない", () => {
    expect(findGitCommit("git commit -m x && git status")?.chained).toBe(false);
    expect(findGitCommit("git commit -m x\ngit log -1 --oneline")?.chained).toBe(false);
  });

  it("stage していない変更も含める commit は unstaged", () => {
    expect(findGitCommit("git commit -am x")).toEqual({ chained: false, unstaged: true });
    expect(findGitCommit("git commit -m x src/a.ts")).toEqual({ chained: false, unstaged: true });
  });

  it("commit 以外の git や、引数の中の commit には当てない", () => {
    expect(findGitCommit("git status")).toBeNull();
    expect(findGitCommit("git log --grep commit")).toBeNull();
    expect(findGitCommit("git commit-tree HEAD^{tree}")).toBeNull();
    expect(findGitCommit('echo "git commit -m x"')).toBeNull();
    expect(findGitCommit("npm run commit")).toBeNull();
    expect(findGitCommit("")).toBeNull();
  });
});

describe("dropIncoming", () => {
  const finding = (file: string, line = 1): Finding => ({ rule: "aws-access-token", file, line, commit: "" });

  it("相手側から来ただけのファイルのものを外し、残りを返す", () => {
    const result: ScanResult = { kind: "leaks", findings: [finding("theirs.ts"), finding("mine.ts")] };
    expect(dropIncoming(result, (file) => file === "theirs.ts")).toEqual({
      kind: "leaks",
      findings: [finding("mine.ts")],
    });
  });

  it("1つも残らなければ、秘密なしにする", () => {
    const result: ScanResult = {
      kind: "leaks",
      findings: [finding("theirs.ts", 1), finding("theirs.ts", 5)],
    };
    const asked: string[] = [];
    expect(
      dropIncoming(result, (file) => {
        asked.push(file);
        return true;
      }),
    ).toEqual({ kind: "clean" });
    expect(asked).toEqual(["theirs.ts"]);
  });

  it("秘密が見つかっていない結果は、そのまま返す", () => {
    const never = (): boolean => {
      throw new Error("呼ばれないはず");
    };
    expect(dropIncoming({ kind: "clean" }, never)).toEqual({ kind: "clean" });
    expect(dropIncoming({ kind: "missing" }, never)).toEqual({ kind: "missing" });
  });
});

describe("decide", () => {
  const finding: Finding = { rule: "aws-access-token", file: "config.ts", line: 3, commit: "" };
  const leaks: ScanResult = { kind: "leaks", findings: [finding] };
  const clean: ScanResult = { kind: "clean" };
  const never = (): ScanResult => {
    throw new Error("呼ばれないはず");
  };

  it("stage 済みの変更に秘密があれば止め、ルール名・ファイル・行を伝える", () => {
    const r = decide(input("git commit -m x"), () => leaks);
    expect(r.code).toBe(2);
    expect(r.message).toContain("commit しようとしている変更");
    expect(r.message).toContain("config.ts:3  aws-access-token");
    expect(r.message).toContain("stage し直して");
    expect(r.message).toContain("ユーザーに確認");
  });

  it("秘密が無ければ通す", () => {
    expect(decide(input("git commit -m x"), () => clean).code).toBe(0);
  });

  it("commit でないコマンドや Bash 以外のツールでは、検査せずに通す", () => {
    expect(decide(input("git status"), never).code).toBe(0);
    expect(decide(input("git add ."), never).code).toBe(0);
    expect(decide(input("git commit -m x", "/tmp", "Read"), never).code).toBe(0);
  });

  it("他のコマンドの後ろにつないだ commit は、検査せずに止め、単独で呼ぶよう案内する", () => {
    const r = decide(input("git add . && git commit -m x"), never);
    expect(r.code).toBe(2);
    expect(r.message).toContain("git add などを先に");
    expect(r.message).toContain("単独で");
  });

  it("stage していない変更も含める commit は、検査せずに止め、stage してから呼ぶよう案内する", () => {
    const r = decide(input("git commit -am x"), never);
    expect(r.code).toBe(2);
    expect(r.message).toContain("git add で stage してから");
  });

  it("-C の指定は作業ディレクトリからの相対で解決する", () => {
    let seen = "";
    decide(input("git -C sub commit -m x", "/work"), (dir) => {
      seen = dir;
      return clean;
    });
    expect(seen).toBe("/work/sub");
  });

  it("git のリポジトリの外・入力が壊れているときは通す", () => {
    expect(decide(input("git commit -m x"), () => ({ kind: "no-repo" })).code).toBe(0);
    expect(decide("{ not json", never).code).toBe(0);
  });

  it("gitleaks が無い・時間切れ・検査を終えられないときは止め、commit をユーザーに頼むよう案内する", () => {
    const missing = decide(input("git commit -m x"), () => ({ kind: "missing" }));
    expect(missing.code).toBe(2);
    expect(missing.message).toContain("gitleaks が見つからず、commit する変更");
    const timeout = decide(input("git commit -m x"), () => ({ kind: "timeout" }));
    expect(timeout.code).toBe(2);
    const failed = decide(input("git commit -m x"), () => ({ kind: "failed", detail: "boom" }));
    expect(failed.code).toBe(2);
    expect(failed.message).toContain("error: boom");
    for (const r of [missing, timeout, failed])
      expect(r.message).toContain("この commit はユーザーに実行を依頼");
  });
});

describe("scanStaged: 実際の git リポジトリ", () => {
  let base: string;
  let repo: string;
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  const write = (name: string, content: string) => fs.writeFileSync(path.join(repo, name), content);
  const commit = input("git commit -m x", "");
  const decideIn = (dir: string) => decide(commit.replace('"cwd":""', `"cwd":${JSON.stringify(dir)}`));

  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "commit-secret-"));
    repo = path.join(base, "repo");
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "t");
    git("config", "commit.gpgsign", "false");
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("git のリポジトリの外では no-repo（gitleaks が無くても通す）", () => {
    expect(scanStaged(base)).toEqual({ kind: "no-repo" });
    expect(decideIn(base).code).toBe(0);
  });

  it.skipIf(HAS_GITLEAKS)("gitleaks が無い環境では missing になり、commit を止める", () => {
    expect(scanStaged(repo)).toEqual({ kind: "missing" });
    expect(decideIn(repo).code).toBe(2);
  });

  describe.skipIf(!HAS_GITLEAKS)("gitleaks がある環境", () => {
    it("最初のコミットでも、stage した秘密で止める（値は出さない）", () => {
      write("a.ts", "export const a = 1;\n");
      git("add", "a.ts");
      expect(decideIn(repo).code).toBe(0);
      write("config.ts", `export const key = "${AWS_KEY}";\n`);
      git("add", "config.ts");
      const r = decideIn(repo);
      expect(r.code).toBe(2);
      expect(r.message).toContain("config.ts:1  aws-access-token");
      expect(r.message).not.toContain(AWS_KEY);
      expect(r.message).not.toContain("（commit");
    });

    it("stage していないファイルの秘密では止めない", () => {
      git("rm", "-q", "--cached", "config.ts");
      expect(decideIn(repo).code).toBe(0);
      git("commit", "-q", "-m", "init");
      expect(decideIn(repo).code).toBe(0);
    });

    it("秘密を消す変更では止めない", () => {
      git("add", "config.ts");
      git("commit", "-q", "-m", "add config");
      write("config.ts", "export const key = process.env.KEY;\n");
      git("add", "config.ts");
      expect(decideIn(repo).code).toBe(0);
      git("commit", "-q", "-m", "remove key");
    });

    it("行末に gitleaks:allow を付けた行は止めない", () => {
      write("b.ts", `export const key = "${AWS_KEY}"; // gitleaks:allow\n`);
      git("add", "b.ts");
      expect(decideIn(repo).code).toBe(0);
      git("rm", "-q", "-f", "--cached", "b.ts");
      fs.rmSync(path.join(repo, "b.ts"));
    });

    it("リポジトリの .gitleaksignore に登録したものと、.gitleaks.toml で除外したパスは止めない", () => {
      write("d.ts", `export const key = "${AWS_KEY}";\n`);
      git("add", "d.ts");
      expect(decideIn(repo).code).toBe(2);
      write(".gitleaksignore", "d.ts:aws-access-token:1\n");
      expect(decideIn(repo).code).toBe(0);
      fs.rmSync(path.join(repo, ".gitleaksignore"));
      expect(decideIn(repo).code).toBe(2);
      write(".gitleaks.toml", GITLEAKS_TOML_ALLOW_D);
      expect(decideIn(repo).code).toBe(0);
      git("rm", "-q", "-f", "--cached", "d.ts");
      for (const name of ["d.ts", ".gitleaks.toml"]) fs.rmSync(path.join(repo, name));
    });

    it("git worktree の中の commit も検査する", () => {
      const wt = path.join(base, "wt");
      git("worktree", "add", "-q", "-b", "wt-branch", wt);
      expect(decideIn(wt).code).toBe(0);
      fs.writeFileSync(path.join(wt, "e.ts"), `export const key = "${AWS_KEY}";\n`);
      execFileSync("git", ["-C", wt, "add", "e.ts"], { stdio: "ignore" });
      const r = decideIn(wt);
      expect(r.code).toBe(2);
      expect(r.message).toContain("e.ts:1");
      expect(decideIn(repo).code).toBe(0);
    });

    it("merge の競合を解消する commit は、相手側から来ただけのファイルの秘密では止めない", () => {
      write("m.txt", "base\n");
      git("add", "m.txt");
      git("commit", "-q", "-m", "base m");
      git("checkout", "-q", "-b", "theirs");
      write("m.txt", "theirs\n");
      write("theirs.ts", `export const key = "${AWS_KEY}";\n`);
      git("add", "m.txt", "theirs.ts");
      git("commit", "-q", "-m", "theirs");
      git("checkout", "-q", "main");
      write("m.txt", "ours\n");
      git("add", "m.txt");
      git("commit", "-q", "-m", "ours");
      expect(() => git("merge", "theirs")).toThrow(); // 競合で止まる
      write("m.txt", "ours and theirs\n");
      git("add", "m.txt");
      expect(decideIn(repo).code).toBe(0);
    });

    it("merge の競合を解消したファイルに書いた秘密は止める", () => {
      write("m.txt", `ours and theirs\nkey = "${AWS_KEY}"\n`);
      git("add", "m.txt");
      const r = decideIn(repo);
      expect(r.code).toBe(2);
      expect(r.message).toContain("m.txt:2");
      expect(r.message).not.toContain("theirs.ts");
      git("merge", "--abort");
    });

    it("merge の途中でなければ、同じ名前のファイルが他のブランチにあっても止める", () => {
      write("theirs.ts", `export const key = "${AWS_KEY}";\n`);
      git("add", "theirs.ts");
      expect(decideIn(repo).code).toBe(2);
      git("rm", "-q", "-f", "--cached", "theirs.ts");
      fs.rmSync(path.join(repo, "theirs.ts"));
    });

    it("時間内に終わらなければ timeout", () => {
      expect(scanStaged(repo, 1)).toEqual({ kind: "timeout" });
    });
  });
});
