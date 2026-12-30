/**
 * hook の定義から「ブロック対象」の一覧と、セッション開始時に注入する案内文を生成する
 *
 * 何が hook で止まるかを散文で別に書くと、hook を変えたときに散文だけが取り残される。
 * 一覧は hook のソース（forbidden-commands の各ルールの message と、commit-secret-check・push-secret-check の SUMMARY）を
 * 唯一の原本として生成し、session-context hook が SessionStart と SubagentStart で Claude のコンテキストに注入する。
 * hook を変えれば案内も自動で追従する。sandbox の外で動かすコマンドの一覧は、推奨設定から同じように生成する。
 *
 * ここは純粋関数のみ。stdout への出力は session-context.ts が担う。
 */

import {
  SUMMARY as COMMIT_SECRET_SUMMARY,
  UNCONFIRMED_SUMMARY as COMMIT_UNCONFIRMED_SUMMARY,
} from "./commit-secret-check.ts";
import { PIPE_TO_SHELL_MESSAGE, RULES } from "./forbidden-commands.ts";
import {
  CHAINED_SUMMARY as PUSH_CHAINED_SUMMARY,
  SUMMARY as PUSH_SECRET_SUMMARY,
} from "./push-secret-check.ts";
import { RECOMMENDED_SETTINGS } from "./settings/recommended.ts";

/**
 * ブロックメッセージから一覧用の短い文言を作る
 *
 * "gh の削除系（repo delete 等）は禁止されています" → "gh の削除系（repo delete 等）"
 * "git push は禁止されています（リモートへの送信。…）" → "git push（リモートへの送信。…）"
 */
export function shortenMessage(message: string): string {
  return message
    .replace(/\s*は禁止されています\s*/, "")
    .replace(/\s+（/g, "（")
    .trim();
}

/** hook が止めるものの箇条書き（同文言は1つにまとめる） */
export function renderForbiddenSection(): string {
  const items = [...RULES.map((r) => r.message), PIPE_TO_SHELL_MESSAGE].map(shortenMessage);
  return [
    ...new Set(items),
    COMMIT_SECRET_SUMMARY,
    COMMIT_UNCONFIRMED_SUMMARY,
    PUSH_SECRET_SUMMARY,
    PUSH_CHAINED_SUMMARY,
  ]
    .map((item) => `- ${item}`)
    .join("\n");
}

/** ブロック対象の一覧（見出し無し） */
export function renderGuardSummary(): string {
  return [
    "以下は hook（claude-code-guardrails）が実行前に機械的にブロックする。",
    "ブロックされたら迂回せず、代替手段を使うかユーザーに依頼する。",
    "迂回とは、止められたのと同じ結果を、別の書き方・別のコマンド・自分で書いたスクリプトで起こすこと。",
    "プロジェクトに元からある手段（package.json の scripts など）は使ってよい。それで足りず、同じ結果が要るときは、ユーザーに依頼する。",
    "git と gh は、下に挙げた形だけ止まる（pull / clone や、単独で呼んだ秘密を含まない commit と push は止まらない）。",
    "",
    renderForbiddenSection(),
  ].join("\n");
}

/** 推奨設定で sandbox の外で動かすコマンド（"git push *" → "git push"） */
export function excludedCommandNames(): string[] {
  return RECOMMENDED_SETTINGS.sandbox.excludedCommands.map((p) => p.replace(/ \*$/, ""));
}

/**
 * sandbox の外で動かすコマンドの呼び方（見出し無し）
 *
 * excludedCommands で外に出るのは、1回の呼び出しが丸ごと当たるときだけ。つないだ呼び出しは sandbox の中で動き、
 * ssh や docker が失敗する。止めているのは Claude Code 本体なので、hook ではなく案内で呼び方を揃える。
 */
export function renderSandboxGuide(): string {
  const names = excludedCommandNames()
    .map((n) => `\`${n}\``)
    .join(" / ");
  return [
    `推奨設定の sandbox では、${names} を sandbox の外で動かす。`,
    "外に出るのは1回の呼び出しが丸ごと当たるときだけなので、単独で呼ぶ。混ぜると sandbox の中で動き、ssh や docker が失敗する。",
    "",
    "- `&&` `;` `|` で他のコマンドとつながない（`| tail` で出力を絞るのも含む）。`2>&1` は付けてよい",
    "- `cd`・`git -C`・`$(...)`・ファイルへのリダイレクトを付けない。別のディレクトリで動かすときは、先に `cd` だけを呼ぶ",
    "- commit の署名に失敗しても、署名を外して（`--no-gpg-sign` など）やり直さない。ユーザーに報告する（gpg-agent や keyboxd が止まっているときは、ユーザーに `gpgconf --launch gpg-agent` / `gpgconf --launch keyboxd` を頼む）",
  ].join("\n");
}

/**
 * git worktree の作り方と入り方（見出し無し）
 *
 * sandbox は、本体の `.git/worktrees/` への書き込みを止める（Claude Code v2.1.323 から）。sandbox の中の
 * `git worktree add` は、checkout より前に `.git/worktrees/<name>` を作れずに失敗する。EnterWorktree ツールなら
 * Claude Code 自身が `.claude/worktrees/<name>` に作るので止まらず、Claude が選べるのは名前だけ。作った後の Bash は
 * sandbox の中で動く。worktree の中で作業するときは、本体の .git への書き込みを Claude Code が許す。
 *
 * 許すのは、セッションが入っている worktree の分だけ。本体の checkout にいるまま `cd` や `git -C` で別の worktree の
 * commit をすると、`.git/worktrees/<name>/index.lock` を作れずに失敗する。EnterWorktree の `path` で入れば通る。
 * sandbox.filesystem.allowWrite を足しても通らない。
 */
export function renderWorktreeGuide(): string {
  return [
    "worktree は Bash の `git worktree add` ではなく EnterWorktree ツールで作る（プロジェクトの中の `.claude/worktrees/<name>` にできる）。sandbox の中の `git worktree add` は、`.git/worktrees/` に書けずに失敗する。",
    "",
    "- 既存の branch を使うなど EnterWorktree で作れないときは、ユーザーに自分のターミナルで `git worktree add .claude/worktrees/<name> <branch>` を実行してもらい、EnterWorktree の `path` で入る。`../` などプロジェクトの外には作らない",
    "- すでにある worktree で作業するときは、`cd` や `git -C` ではなく EnterWorktree の `path` で入る。入っていない worktree の `git commit` は、sandbox に止められて失敗する",
    "- `.claude/worktrees/` が git に無視されていなければ、`.git/info/exclude` に足す（足さないと本体の `git status` に出て、`git add -A` で入れ子のリポジトリとして入る）",
  ].join("\n");
}

/**
 * セッション開始時に Claude へ注入する案内文の全体
 *
 * 秘密ファイルの扱いの約束、ブロック対象の一覧、sandbox の外で動かすコマンドの呼び方、worktree の作り方と入り方。
 */
export function renderSessionContext(): string {
  return [
    "# claude-code-guardrails",
    "",
    "## セキュリティ",
    "",
    "- .env・認証情報・鍵などの秘密ファイルを、変数展開（`cat $f`）やコマンド置換（`cat $(...)`）経由で読まない",
    "- ガードを迂回する読み方をしない。読み取りを止められたら、迂回せずユーザーに報告する",
    "",
    "## ブロック対象（hook）",
    "",
    renderGuardSummary(),
    "",
    "## sandbox の外で動かすコマンド",
    "",
    renderSandboxGuide(),
    "",
    "## git worktree",
    "",
    renderWorktreeGuide(),
  ].join("\n");
}
