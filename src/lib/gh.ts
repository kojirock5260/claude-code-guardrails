/**
 * gh のコマンドの木を、入っている gh 自身に聞く
 *
 * `gh repo deploy-key delete` のように、サブコマンドの下にさらにサブコマンドを持つものは、gh の版で増える。
 * 一覧を手で持たず、`gh help reference`（通信もログインも要らない）の見出しから読む。
 */
import { spawnSync } from "node:child_process";

export interface GhCommand {
  /** コマンド名の並び（`gh repo deploy-key delete` なら ["repo", "deploy-key", "delete"]） */
  path: string[];
  /** 別名の並び（`gh secret delete` なら [["secret", "remove"]]） */
  aliases: string[][];
}

/** `gh secret delete <secret-name> [flags]` から、コマンド名の並びを取り出す */
function commandPath(usage: string): string[] {
  const words = usage.trim().split(/\s+/).slice(1);
  const end = words.findIndex((w) => !/^[a-z][a-z0-9-]*$/.test(w));
  return end === -1 ? words : words.slice(0, end);
}

/**
 * `gh help reference` の見出し（`### gh secret delete <secret-name> [flags]`）と、その下の Aliases の節を読む
 *
 * コマンドの見出しは `##` より深い。`# gh reference` は題名なので読まない。
 */
export function parseGhReference(text: string): GhCommand[] {
  const commands: GhCommand[] = [];
  const lines = text.split("\n");
  for (const [i, line] of lines.entries()) {
    const head = /^##+ (gh .+)$/.exec(line);
    if (head) commands.push({ path: commandPath(head[1]), aliases: [] });
    if (line.trim() !== "Aliases") continue;
    const list = lines.slice(i + 1).find((l) => l.trim() !== "") ?? "";
    commands.at(-1)?.aliases.push(...list.split(",").map(commandPath));
  }
  return commands;
}

/**
 * その下にサブコマンドを持つコマンド（"repo deploy-key" の形。2語以上）
 *
 * 別名でも当たるよう、各語を別名に置き換えた並び（`codespace ports` なら `cs ports` も）を入れる。
 */
export function ghSubgroups(commands: GhCommand[]): Set<string> {
  const aliases = new Map(commands.map((c) => [c.path.join(" "), c.aliases]));
  /** その並びの最後の語の呼び名（本名と、別名の最後の語） */
  const names = (path: string[]) => [path, ...(aliases.get(path.join(" ")) ?? [])].map((p) => p.at(-1) ?? "");
  const groups = new Set<string>();
  for (const { path } of commands) {
    let spellings: string[][] = [[]];
    for (let n = 1; n < path.length; n++) {
      const last = names(path.slice(0, n));
      spellings = spellings.flatMap((s) => last.map((name) => [...s, name]));
      if (n >= 2) for (const s of spellings) groups.add(s.join(" "));
    }
  }
  return groups;
}

let loaded: Set<string> | null | undefined;

/** 入っている gh の、その下にサブコマンドを持つコマンド。gh が無い・一覧を読めないときは null */
export function loadGhSubgroups(): Set<string> | null {
  if (loaded !== undefined) return loaded;
  const r = spawnSync("gh", ["help", "reference"], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 5000,
  });
  const commands = r.status === 0 ? parseGhReference(r.stdout) : [];
  loaded = commands.length > 0 ? ghSubgroups(commands) : null;
  return loaded;
}
