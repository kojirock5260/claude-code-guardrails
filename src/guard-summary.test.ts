import { describe, expect, it } from "vitest";
import {
  SUMMARY as COMMIT_SECRET_SUMMARY,
  UNCONFIRMED_SUMMARY as COMMIT_UNCONFIRMED_SUMMARY,
} from "./commit-secret-check.ts";
import { PIPE_TO_SHELL_MESSAGE, RULES } from "./forbidden-commands.ts";
import {
  excludedCommandNames,
  renderForbiddenSection,
  renderGuardSummary,
  renderSandboxGuide,
  renderSessionContext,
  renderWorktreeGuide,
  shortenMessage,
} from "./guard-summary.ts";
import {
  CHAINED_SUMMARY as PUSH_CHAINED_SUMMARY,
  SUMMARY as PUSH_SECRET_SUMMARY,
} from "./push-secret-check.ts";
import { RECOMMENDED_SETTINGS } from "./settings/recommended.ts";

describe("guard-summary", () => {
  describe("shortenMessage", () => {
    it("末尾の「は禁止されています」を落とす", () => {
      expect(shortenMessage("gh の削除系（repo delete 等）は禁止されています")).toBe(
        "gh の削除系（repo delete 等）",
      );
    });

    it("途中の「は禁止されています」を落とし、後ろの括弧を詰める", () => {
      expect(
        shortenMessage("git push は禁止されています（リモートへの送信。ローカルのコミットまでは可）"),
      ).toBe("git push（リモートへの送信。ローカルのコミットまでは可）");
    });
  });

  describe("renderForbiddenSection", () => {
    const rendered = renderForbiddenSection();

    it("forbidden-commands の全ルールと、commit-secret-check・push-secret-check の内容が一覧に載る", () => {
      for (const { message } of RULES) expect(rendered).toContain(shortenMessage(message));
      expect(rendered).toContain(shortenMessage(PIPE_TO_SHELL_MESSAGE));
      expect(rendered).toContain(COMMIT_SECRET_SUMMARY);
      expect(rendered).toContain(COMMIT_UNCONFIRMED_SUMMARY);
      expect(rendered).toContain(PUSH_SECRET_SUMMARY);
      expect(rendered).toContain(PUSH_CHAINED_SUMMARY);
    });

    it("同じ文言は1つにまとめる", () => {
      const lines = rendered.split("\n");
      expect(new Set(lines).size).toBe(lines.length);
    });
  });

  describe("renderGuardSummary", () => {
    const rendered = renderGuardSummary();

    it("一覧と、迂回しない・ユーザーに依頼する、という約束を含む", () => {
      expect(rendered).toContain(renderForbiddenSection());
      expect(rendered).toContain("ブロックされたら迂回せず");
    });

    it("迂回と代替手段の境目を含む（言い換えは迂回、プロジェクトに元からある手段は使ってよい）", () => {
      expect(rendered).toContain("迂回とは、止められたのと同じ結果を");
      expect(rendered).toContain("プロジェクトに元からある手段（package.json の scripts など）は使ってよい");
    });
  });

  describe("renderSandboxGuide", () => {
    const rendered = renderSandboxGuide();

    it("推奨設定の excludedCommands から、末尾の * を外した名前を作る", () => {
      expect(excludedCommandNames()).toHaveLength(RECOMMENDED_SETTINGS.sandbox.excludedCommands.length);
      expect(excludedCommandNames()).toContain("git push");
      expect(excludedCommandNames()).toContain("docker");
      expect(excludedCommandNames().every((n) => !n.endsWith("*"))).toBe(true);
    });

    it("外で動かすコマンドをすべて挙げ、単独で呼ぶよう案内する", () => {
      for (const name of excludedCommandNames()) expect(rendered).toContain(`\`${name}\``);
      expect(rendered).toContain("単独で呼ぶ");
      expect(rendered).toContain("`| tail`");
    });

    it("署名の失敗を、署名を外して片付けないよう案内する", () => {
      expect(rendered).toContain("署名を外して");
    });
  });

  describe("renderWorktreeGuide", () => {
    const rendered = renderWorktreeGuide();

    it("worktree をプロジェクトの中に作り、git に無視させるよう案内する", () => {
      expect(rendered).toContain("`.claude/worktrees/<name>`");
      expect(rendered).toContain("`.git/info/exclude`");
    });

    it("Bash の git worktree add ではなく EnterWorktree ツールで作るよう案内する", () => {
      expect(rendered).toContain("EnterWorktree ツールで作る");
      expect(rendered).toContain("EnterWorktree の `path` で入る");
    });

    it("git worktree add が失敗する理由を、sandbox が .git/worktrees/ への書き込みを止めることとして伝える", () => {
      expect(rendered).toContain(
        "sandbox の中の `git worktree add` は、`.git/worktrees/` に書けずに失敗する",
      );
      // checkout で書くファイル（.vscode/ など）は、いまの失敗の理由ではない
      expect(rendered).not.toContain(".vscode");
    });

    it("すでにある worktree には、cd や git -C ではなく EnterWorktree の path で入るよう案内する", () => {
      expect(rendered).toContain("すでにある worktree");
      expect(rendered).toContain("`cd` や `git -C` ではなく EnterWorktree の `path` で入る");
      expect(rendered).toContain("`git commit`");
    });
  });

  describe("renderSessionContext", () => {
    const rendered = renderSessionContext();

    it("セキュリティの約束・ブロック対象の一覧・sandbox の外で動かすコマンドの呼び方・worktree の作り方を含む", () => {
      expect(rendered).toContain("## セキュリティ");
      expect(rendered).toContain("変数展開");
      expect(rendered).toContain("## ブロック対象（hook）");
      expect(rendered).toContain(renderGuardSummary());
      expect(rendered).toContain("## sandbox の外で動かすコマンド");
      expect(rendered).toContain(renderSandboxGuide());
      expect(rendered).toContain("## git worktree");
      expect(rendered).toContain(renderWorktreeGuide());
    });
  });
});
