import { describe, expect, it } from "vitest";
import {
  commandWords,
  findGitCalls,
  gitSubcommand,
  isShell,
  parseCommand,
  subcommandCandidates,
} from "./shell.ts";

/** 部分ごとの語の並び */
const words = (command: string): string[][] => parseCommand(command).segments.map((s) => s.words);

describe("parseCommand: 区切り", () => {
  it("; & | ( ) と改行で区切る", () => {
    expect(words("cd x && ls -la | cat\nnpm test; echo ok")).toEqual([
      ["cd", "x"],
      ["ls", "-la"],
      ["cat"],
      ["npm", "test"],
      ["echo", "ok"],
    ]);
    expect(words("(cd app && make)")).toEqual([["cd", "app"], ["make"]]);
  });

  it("行の継続（\\ と改行）はつなげる", () => {
    expect(words("git push \\\n  --force origin main")).toEqual([
      ["git", "push", "--force", "origin", "main"],
    ]);
  });

  it("語の先頭の # から行末まではコメント", () => {
    expect(words("ls # don't; rm -rf x\necho a#b")).toEqual([["ls"], ["echo", "a#b"]]);
  });

  it("| でつながった右側は、左側の語を持つ（|| は持たない）", () => {
    const piped = parseCommand("curl -s https://x.example | sh").segments;
    expect(piped[1].from).toEqual(["curl", "-s", "https://x.example"]);
    expect(piped[0].from).toBeNull();
    expect(parseCommand("a || b").segments[1].from).toBeNull();
    expect(parseCommand("a |\n\n b").segments[1].from).toEqual(["a"]);
  });
});

describe("parseCommand: クォート", () => {
  it("クォートの中は区切らず、クォートを外して1語にする", () => {
    expect(words(`git commit -m "fix; rm -rf a | b" && echo 'x && y'`)).toEqual([
      ["git", "commit", "-m", "fix; rm -rf a | b"],
      ["echo", "x && y"],
    ]);
    expect(words(`echo "a \\"b\\" c" $'it\\'s' \\;`)).toEqual([["echo", 'a "b" c', "it's", ";"]]);
  });

  it("空のクォートは空の語として残す", () => {
    expect(words(`git commit -m ""`)).toEqual([["git", "commit", "-m", ""]]);
  });
});

describe("parseCommand: heredoc", () => {
  it("本文はコマンドとして読まない", () => {
    expect(words("cat > a.md <<'EOF'\nnpm install\nrm -rf x\nEOF\necho done")).toEqual([
      ["cat"],
      ["echo", "done"],
    ]);
  });

  it("<<- は行頭のタブを除いて区切りと比べ、複数の heredoc は順に読む", () => {
    expect(words("cat <<-A <<B\n\tone\n\tA\ntwo\nB\necho done")).toEqual([["cat"], ["echo", "done"]]);
  });

  it("$( ) の中の heredoc も読む（本文の中のクォートや括弧に惑わされない）", () => {
    const command = `git commit -m "$(cat <<'EOF'\nfix: don't (rm -rf x)\nEOF\n)" && git status`;
    expect(words(command)).toEqual([["cat"], ["git", "commit", "-m", "$()"], ["git", "status"]]);
  });

  it("<<< の文字列は引数に入れない", () => {
    expect(words(`grep foo <<< "rm -rf x; ls"`)).toEqual([["grep", "foo"]]);
  });
});

describe("parseCommand: $( ) とバッククォート", () => {
  it("中の部分を、深さを1つ増やして先に並べる", () => {
    const { segments } = parseCommand('git push origin "$(git branch --show-current)"');
    expect(segments.map((s) => [s.depth, ...s.words])).toEqual([
      [1, "git", "branch", "--show-current"],
      [0, "git", "push", "origin", "$()"],
    ]);
    expect(words("echo `date` $(( 1 << 2 ))\nls")).toEqual([["date"], ["1"], ["echo", "$()", "$()"], ["ls"]]);
  });
});

describe("parseCommand: リダイレクト", () => {
  it("fd の数字とリダイレクト先は引数に入れない", () => {
    expect(words("git push origin main 2>&1 | tail -3")).toEqual([
      ["git", "push", "origin", "main"],
      ["tail", "-3"],
    ]);
    expect(words(`make > "out file.log" 2>/dev/null &> all.log < in.txt`)).toEqual([["make"]]);
    expect(words(">out rm -rf x")).toEqual([["rm", "-rf", "x"]]);
  });
});

describe("parseCommand: シェルに渡すスクリプト", () => {
  it("sh -c の文字列と、シェルが受け取る heredoc の本文は、中の部分も足す", () => {
    expect(words(`sudo bash -lc "cd app && make"`)).toEqual([
      ["sudo", "bash", "-lc", "cd app && make"],
      ["cd", "app"],
      ["make"],
    ]);
    expect(words("docker exec -i app sh <<'EOF'\ncd app\nmake\nEOF")).toEqual([
      ["docker", "exec", "-i", "app", "sh"],
      ["cd", "app"],
      ["make"],
    ]);
  });

  it("シェルでないコマンドの -c は読まない", () => {
    expect(words(`rg -c "a && b"`)).toEqual([["rg", "-c", "a && b"]]);
  });
});

describe("parseCommand: find -exec", () => {
  it("-exec のコマンドを、深さを1つ増やした部分として足す（複数あればすべて）", () => {
    const { segments } = parseCommand("find . -name '*.log' -exec gzip {} \\; -execdir rm -rf {} +");
    expect(segments.map((s) => [s.depth, ...s.words])).toEqual([
      [0, "find", ".", "-name", "*.log", "-exec", "gzip", "{}", ";", "-execdir", "rm", "-rf", "{}", "+"],
      [1, "gzip", "{}"],
      [1, "rm", "-rf", "{}"],
    ]);
  });

  it("find でないコマンドの -exec は読まない", () => {
    expect(words("echo -exec rm -rf x")).toEqual([["echo", "-exec", "rm", "-rf", "x"]]);
  });
});

describe("parseCommand: 読み切れないとき", () => {
  it("open を立て、クォートを読まずに区切った部分も足す", () => {
    const r = parseCommand('echo "abc; rm -rf dist');
    expect(r.open).toBe(true);
    expect(r.segments.map((s) => s.words)).toContainEqual(["rm", "-rf", "dist"]);
  });

  it("閉じない heredoc・$( )・深すぎる入れ子も読み切れない", () => {
    expect(parseCommand("cat <<EOF\nbody").open).toBe(true);
    expect(parseCommand("echo $(ls").open).toBe(true);
    expect(parseCommand(`echo ${"$(".repeat(100)}`).open).toBe(true);
  });

  it("読み切れたら open は立たない", () => {
    expect(parseCommand(`git commit -m "$(cat <<'EOF'\nmsg\nEOF\n)"`).open).toBe(false);
    expect(parseCommand("").open).toBe(false);
  });
});

describe("commandWords", () => {
  it("前置き（sudo / env / 代入）を読み飛ばし、コマンド名はパスを除く", () => {
    expect(commandWords(["sudo", "/bin/rm", "-rf", "dir"])).toEqual(["rm", "-rf", "dir"]);
    expect(commandWords(["FOO=1", "env", "-i", "npm", "install"])).toEqual(["npm", "install"]);
  });

  it("コマンドが無ければ空", () => {
    expect(commandWords(["FOO=1"])).toEqual([]);
    expect(commandWords([])).toEqual([]);
    expect(commandWords(["xargs", "-0"])).toEqual([]);
  });

  it("後ろにコマンドが続く予約語（then / do / { / ! など）を読み飛ばす", () => {
    expect(commandWords(["then", "rm", "-rf", "dist"])).toEqual(["rm", "-rf", "dist"]);
    expect(commandWords(["do", "npm", "install"])).toEqual(["npm", "install"]);
    expect(commandWords(["if", "!", "git", "push"])).toEqual(["git", "push"]);
    expect(commandWords(["{", "rm", "-rf", "dist"])).toEqual(["rm", "-rf", "dist"]);
    expect(commandWords(["function", "clean", "{", "rm", "-rf", "dist"])).toEqual(["rm", "-rf", "dist"]);
  });

  it("予約語でも、引数の位置にあれば読み飛ばさない", () => {
    expect(commandWords(["echo", "then", "rm", "-rf", "dist"])).toEqual([
      "echo",
      "then",
      "rm",
      "-rf",
      "dist",
    ]);
    expect(commandWords(["for", "d", "in", "a", "b"])).toEqual(["for", "d", "in", "a", "b"]);
  });

  it("別のコマンドを実行する前置きは、オプションとその値も読み飛ばす", () => {
    expect(commandWords(["sudo", "-u", "root", "rm", "-rf", "dir"])).toEqual(["rm", "-rf", "dir"]);
    expect(commandWords(["/usr/bin/env", "-u", "CI", "FOO=1", "npm", "ci"])).toEqual(["npm", "ci"]);
    expect(commandWords(["timeout", "-s", "KILL", "5", "rm", "-rf", "x"])).toEqual(["rm", "-rf", "x"]);
    expect(commandWords(["nice", "-n", "10", "rm", "-rf", "x"])).toEqual(["rm", "-rf", "x"]);
    expect(commandWords(["xargs", "-0", "-n", "1", "-I", "{}", "rm", "-rf", "{}"])).toEqual([
      "rm",
      "-rf",
      "{}",
    ]);
    expect(commandWords(["nohup", "nice", "timeout", "60", "git", "push"])).toEqual(["git", "push"]);
  });
});

describe("gitSubcommand", () => {
  it("グローバルオプションを読み飛ばしてサブコマンドを返し、-C の作業ディレクトリを拾う", () => {
    expect(gitSubcommand(["push", "origin", "main"])).toEqual({ sub: "push", rest: ["origin", "main"] });
    expect(gitSubcommand(["-c", "a=b", "--no-pager", "log"])).toEqual({ sub: "log", rest: [] });
    expect(gitSubcommand(["-C", "sub", "push"])).toEqual({ sub: "push", rest: [], dir: "sub" });
    expect(gitSubcommand(["--version"])).toBeNull();
  });
});

describe("subcommandCandidates", () => {
  const subs = (args: string[]) => subcommandCandidates(args).map((c) => c.sub);

  it("オプションが無ければ、最初の語がサブコマンド。後ろの語も返す", () => {
    expect(subcommandCandidates(["delete", "v1", "--yes"])).toEqual([
      { sub: "delete", rest: ["v1", "--yes"] },
    ]);
  });

  it("値を取るかもしれないオプションの次の語は、値とサブコマンドの両方の読み方を返す", () => {
    expect(subcommandCandidates(["-R", "o/r", "delete", "v1"])).toEqual([
      { sub: "o/r", rest: ["delete", "v1"] },
      { sub: "delete", rest: ["v1"] },
    ]);
    expect(subs(["--repo", "o/r", "delete"])).toEqual(["o/r", "delete"]);
    expect(subs(["--a", "--b", "x", "y", "z"])).toEqual(["x", "y"]);
  });

  it("--name=値 と -abc は1語で終わるので、次の語がサブコマンド", () => {
    expect(subs(["--repo=o/r", "delete", "v1"])).toEqual(["delete"]);
    expect(subs(["-R=o/r", "delete", "v1"])).toEqual(["delete"]);
    expect(subs(["-abc", "delete", "v1"])).toEqual(["delete"]);
  });

  it("-- の後ろと、オプションだけの並びには、サブコマンドが無い", () => {
    expect(subs(["--", "delete", "v1"])).toEqual([]);
    expect(subs(["--version"])).toEqual([]);
    expect(subs([])).toEqual([]);
  });
});

describe("isShell", () => {
  it("シェルの名前（パス付きも）だけ当たる", () => {
    expect(isShell("bash")).toBe(true);
    expect(isShell("/bin/sh")).toBe(true);
    expect(isShell("ssh")).toBe(false);
    expect(isShell(undefined)).toBe(false);
  });
});

describe("findGitCalls", () => {
  it("指定したサブコマンドの呼び出しを、後ろの語・-C の指定つきで返す", () => {
    expect(findGitCalls("git -C sub commit -m x", "commit")).toEqual([
      { rest: ["-m", "x"], dir: "sub", chained: false },
    ]);
    expect(findGitCalls("git status", "commit")).toEqual([]);
    expect(findGitCalls('git commit -m "git push"', "push")).toEqual([]);
  });

  it("前に他のコマンドがある呼び出しは chained。引数を作る $( ) は数えない", () => {
    expect(findGitCalls("git add . && git commit -m x", "commit").map((c) => c.chained)).toEqual([true]);
    expect(findGitCalls("git commit -m a; git commit -m b", "commit").map((c) => c.chained)).toEqual([
      false,
      true,
    ]);
    expect(findGitCalls('git commit -m "$(cat msg.txt)"', "commit").map((c) => c.chained)).toEqual([false]);
  });
});
