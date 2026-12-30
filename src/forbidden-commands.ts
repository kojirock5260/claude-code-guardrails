/**
 * PreToolUse(Bash): sandbox で止められない危険な操作を止める
 *
 * git の通信と gh は sandbox の外で動かし、取ってきたスクリプトは sandbox の中でも実行できるので、
 * 次の2つは sandbox では止まらない。これを代表的な書き方だけ止める（うっかり防止。意図的な回避は防げない）。
 *
 *   A. リモートを消す操作: git push --force / --delete / :branch / +branch、gh の削除のサブコマンド
 *      （repo delete / release delete-asset / secret remove 等）、gh api -X DELETE
 *      （--force-with-lease は通す。rebase したブランチの push し直しに使う）
 *   B. 取ってきたスクリプトの実行: curl … | sh、wget … | sh
 *
 * 判定は、コマンドを部分（; & | ( ) と改行で区切ったもの）ごとの語に分けて行う（lib/shell.ts）。クォートと
 * heredoc を読んでから区切り、語の先頭のコマンド名で見るので、コミットメッセージ・検索語・heredoc の本文の中の
 * 「git push --force」には当たらない。`$( )` の中と、シェルに渡すスクリプト（`sh -c '…'`、`bash <<EOF`）は見る。
 * 予約語（then / do / { 等）の後ろと、別のコマンドを実行するコマンド（sudo / xargs / timeout 等、find -exec）の
 * 後ろのコマンドも見る。変数の展開はしない。`npm run release` のように、操作が文字列に現れないものは判定できない。
 *
 * 入力を読めないときは止める（fail-closed）。hook を起動できないとき（node が無い等）は、hooks.json の
 * `onFailure: "block"` で Claude Code が止める。
 */
import { isEntry } from "./lib/entry.ts";
import { loadGhSubgroups } from "./lib/gh.ts";
import {
  commandWords,
  gitSubcommand,
  isShell,
  parseCommand,
  type Segment,
  subcommandCandidates,
} from "./lib/shell.ts";
import { parseStdin, readStdin } from "./lib/stdin.ts";
import type { CheckResult, ToolUseInput } from "./lib/types.ts";

/**
 * gh のコマンドのうち、その下にさらにサブコマンドを持つもの（"repo deploy-key" の形）を返す
 *
 * `gh repo deploy-key delete` は3語めがサブコマンドで、`gh release view delete` は3語めがタグ名。見分けるには
 * gh のコマンドの木が要るので、入っている gh に聞く（lib/gh.ts）。分からないときは null。
 */
export type GhSubgroups = () => Set<string> | null;

interface Rule {
  message: string;
  /** 部分ごとの語の並び（先頭がコマンド名）で判定する */
  test: (words: string[], ghSubgroups: GhSubgroups) => boolean;
}

/** 削除のサブコマンドの名前。delete / delete-asset / item-delete と、delete の別名の remove */
function isDeleteName(name: string | undefined): boolean {
  return name === "remove" || (name?.split("-").includes("delete") ?? false);
}

/**
 * gh のサブコマンドが削除か。オプションを読み飛ばし、サブコマンドの名前で見る
 *
 * 2語め（`gh release delete`）は、名前だけで決まる。3語め以降（`gh repo deploy-key delete`）は、手前がサブコマンドを
 * 持つコマンドのときだけ見る。gh に聞くのは、後ろに削除の名前があるときだけ。分からないとき（gh が無い等）は止める。
 */
function ghDeletes(args: string[], ghSubgroups: GhSubgroups): boolean {
  const isSubgroup = (path: string[]) => ghSubgroups()?.has(path.join(" ")) ?? true;
  const below = (path: string[], rest: string[]): boolean =>
    subcommandCandidates(rest).some(
      (c) =>
        isDeleteName(c.sub) ||
        (c.rest.some(isDeleteName) && isSubgroup([...path, c.sub]) && below([...path, c.sub], c.rest)),
    );
  return subcommandCandidates(args).some((group) => below([group.sub], group.rest));
}

/**
 * gh api の HTTP メソッドが DELETE か
 *
 * -X DELETE / -XDELETE / -X=DELETE / --method DELETE / --method=DELETE と、-iX のようなまとめ書きを読む。
 * gh はメソッドを大文字にして送るので、大文字と小文字は区別しない。
 */
function ghApiDeletes(args: string[]): boolean {
  return args.some((a, i) => {
    const m = /^--method(?:=(.*))?$/s.exec(a) ?? /^-[a-zA-Z]*?X=?(.*)$/s.exec(a);
    return m !== null && /^delete$/i.test(m[1] || (args[i + 1] ?? ""));
  });
}

export const RULES: Rule[] = [
  // === A. リモートを消す操作 ===
  {
    message:
      "git push --force / --delete（リモートの履歴・ブランチを消す。--force-with-lease は可）は禁止されています",
    test: ([name, ...args]) => {
      if (name !== "git") return false;
      const g = gitSubcommand(args);
      if (g?.sub !== "push") return false;
      return g.rest.some(
        (a) =>
          /^-[a-zA-Z]*[fd][a-zA-Z]*$/.test(a) ||
          /^--(?:force|delete|mirror|prune)(?:=|$)/.test(a) ||
          /^[+:]./.test(a),
      );
    },
  },
  {
    message:
      "gh の削除系（repo delete / release delete-asset / secret remove / api -X DELETE 等）は禁止されています",
    test: ([name, ...args], ghSubgroups) => {
      if (name !== "gh") return false;
      const api = subcommandCandidates(args).filter((c) => c.sub === "api");
      return api.length > 0 ? api.some((c) => ghApiDeletes(c.rest)) : ghDeletes(args, ghSubgroups);
    },
  },
];

// === B. 取ってきたスクリプトの実行 ===
export const PIPE_TO_SHELL_MESSAGE = "curl … | sh（取ってきたスクリプトの実行）は禁止されています";

/** 取ってきたスクリプトをシェルに流し込む（curl … | sh）。| の左が curl / wget で、右がシェル */
function pipesToShell(seg: Segment): boolean {
  if (!seg.from) return false;
  const fetcher = commandWords(seg.from)[0];
  return (fetcher === "curl" || fetcher === "wget") && isShell(commandWords(seg.words)[0]);
}

/** 読み切れなかったコマンドは、元の文字列でも curl … | sh を探す */
const PIPE_TO_SHELL_LOOSE = /\b(?:curl|wget)\b[^|;&\n]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/;

/** 止めたあとにすること。セッション開始時の案内（guard-summary）と同じ約束を、止めた場面でも伝える */
export const NEXT_STEP = "迂回せず、代替手段を使うかユーザーに依頼してください。";

function blocked(reason: string, command: string): CheckResult {
  const preview = command.length > 120 ? `${command.slice(0, 120)}...` : command;
  return { blocked: true, message: `BLOCKED: ${reason}\n  command: ${preview}\n  ${NEXT_STEP}` };
}

/** 入力を読めずに止めたあとにすること。原因はコマンドではなく hook の側にあるので、言い換えさせない */
export const HOOK_FAILURE_NEXT_STEP =
  "hook の不具合です。書き方を変えて繰り返さず、ユーザーに報告してください。";

/** 入力を読めずに止めたときの文言（fail-closed） */
function unreadable(detail: string): string {
  return `BLOCKED (fail-closed): forbidden-commands が入力を読めませんでした\n  error: ${detail}\n  ${HOOK_FAILURE_NEXT_STEP}`;
}

/** コマンドを判定する。gh のコマンドの木は、指定が無ければ入っている gh に聞く */
export function checkCommand(command: string, ghSubgroups: GhSubgroups = loadGhSubgroups): CheckResult {
  const { segments, open } = parseCommand(command);
  for (const seg of segments) {
    if (pipesToShell(seg)) return blocked(PIPE_TO_SHELL_MESSAGE, command);
    const words = commandWords(seg.words);
    if (words.length === 0) continue;
    for (const rule of RULES) if (rule.test(words, ghSubgroups)) return blocked(rule.message, command);
  }
  if (open && PIPE_TO_SHELL_LOOSE.test(command)) return blocked(PIPE_TO_SHELL_MESSAGE, command);
  return { blocked: false, message: "" };
}

/** stdin の生 JSON から exit code を決める。読めないときは止める（fail-closed） */
export function decide(raw: string): { code: 0 | 2; message?: string } {
  try {
    const data = parseStdin<ToolUseInput>(raw);
    if (data.tool_name !== "Bash") return { code: 0 };
    const r = checkCommand(data.tool_input?.command ?? "");
    return r.blocked ? { code: 2, message: r.message } : { code: 0 };
  } catch (err) {
    return { code: 2, message: unreadable(err instanceof Error ? err.message : String(err)) };
  }
}

async function main(): Promise<void> {
  let raw = "";
  try {
    raw = await readStdin();
  } catch (err) {
    console.error(unreadable(String(err)));
    process.exit(2);
  }
  const { code, message } = decide(raw);
  if (message) console.error(message);
  process.exit(code);
}

if (isEntry(import.meta.url)) main();
