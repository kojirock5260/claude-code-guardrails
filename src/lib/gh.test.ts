import { describe, expect, it } from "vitest";
import { ghSubgroups, loadGhSubgroups, parseGhReference } from "./gh.ts";

/** `gh help reference` の出力の形（見出しの深さ・引数の書き方・Aliases の節）を写した見本 */
const REFERENCE = `# gh reference

## gh codespace

Connect to and manage codespaces

Aliases

gh cs

### gh codespace cp [-e] [-r] [-- [<scp flags>...]] <sources>... <dest>

Copy files between local and remote file systems

### gh codespace delete [flags]

Delete codespaces

### gh codespace ports [flags]

List ports in a codespace

#### gh codespace ports forward <remote-port>:<local-port>... [flags]

Forward ports

## gh extension

Manage gh extensions

Aliases

gh extensions, gh ext

### gh extension list

List installed extension commands

### gh extension upgrade {<name> | --all} [flags]

Upgrade installed extensions

## gh repo <command>

Manage repositories

### gh repo deploy-key <command>

Manage deploy keys in a repository

#### gh repo deploy-key delete <key-id>

Delete a deploy key from a GitHub repository

### gh repo view [<repository>] [flags]

View a repository

## gh secret <command>

Manage GitHub secrets

### gh secret delete <secret-name> [flags]

Delete secrets

Aliases

gh secret remove
`;

describe("parseGhReference", () => {
  const commands = parseGhReference(REFERENCE);
  const find = (path: string) => commands.find((c) => c.path.join(" ") === path);

  it("見出しから、コマンド名の並びを読む（引数とオプションの手前まで）", () => {
    expect(commands.map((c) => c.path.join(" "))).toEqual([
      "codespace",
      "codespace cp",
      "codespace delete",
      "codespace ports",
      "codespace ports forward",
      "extension",
      "extension list",
      "extension upgrade",
      "repo",
      "repo deploy-key",
      "repo deploy-key delete",
      "repo view",
      "secret",
      "secret delete",
    ]);
  });

  it("Aliases の節を、直前の見出しのコマンドの別名として読む", () => {
    expect(find("codespace")?.aliases).toEqual([["cs"]]);
    expect(find("extension")?.aliases).toEqual([["extensions"], ["ext"]]);
    expect(find("secret delete")?.aliases).toEqual([["secret", "remove"]]);
    expect(find("repo view")?.aliases).toEqual([]);
  });

  it("gh の一覧でない文字列からは、何も読まない", () => {
    expect(parseGhReference("")).toEqual([]);
    expect(parseGhReference("unknown command\n")).toEqual([]);
  });
});

describe("ghSubgroups", () => {
  const groups = ghSubgroups(parseGhReference(REFERENCE));

  it("その下にサブコマンドを持つ、2語以上のコマンドを返す（別名の並びも）", () => {
    expect([...groups].sort()).toEqual(["codespace ports", "cs ports", "repo deploy-key"]);
  });

  it("サブコマンドを持たないコマンドと、1語のコマンドは入れない", () => {
    expect(groups.has("repo view")).toBe(false);
    expect(groups.has("secret delete")).toBe(false);
    expect(groups.has("repo")).toBe(false);
  });

  it("4語以上のコマンドがあれば、3語のコマンドも返す", () => {
    const deep = ghSubgroups([
      { path: ["a"], aliases: [["x"]] },
      { path: ["a", "b"], aliases: [["a", "y"]] },
      { path: ["a", "b", "c"], aliases: [] },
      { path: ["a", "b", "c", "delete"], aliases: [] },
    ]);
    expect([...deep].sort()).toEqual(["a b", "a b c", "a y", "a y c", "x b", "x b c", "x y", "x y c"]);
  });
});

describe("loadGhSubgroups: 入っている gh に聞く", () => {
  const groups = loadGhSubgroups();

  it.skipIf(groups === null)("gh があれば、サブコマンドを持つコマンドを返す", () => {
    expect(groups?.has("repo deploy-key")).toBe(true);
    expect(groups?.has("release view")).toBe(false);
  });

  it("2回めは、gh を呼び直さずに同じ結果を返す", () => {
    expect(loadGhSubgroups()).toBe(groups);
  });
});
