import { describe, expect, it } from "vitest";
import { renderSessionContext } from "./guard-summary.ts";
import {
  buildOutput,
  displayPath,
  GITLEAKS_MISSING_FOR_CLAUDE,
  GITLEAKS_MISSING_FOR_USER,
  missingSettingKeys,
  parseEvent,
  settingsMissingForUser,
} from "./session-context.ts";
import { RECOMMENDED_SETTINGS } from "./settings/recommended.ts";

describe("session-context", () => {
  const output = buildOutput();

  it("1行の JSON で、SessionStart の additionalContext を返す", () => {
    expect(output).not.toContain("\n");
    const parsed = JSON.parse(output) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(parsed.hookSpecificOutput.hookEventName).toBe("SessionStart");
    expect(parsed.hookSpecificOutput.additionalContext).toBe(renderSessionContext());
  });

  it("注入する案内にブロック対象の一覧を含む", () => {
    const parsed = JSON.parse(output) as { hookSpecificOutput: { additionalContext: string } };
    expect(parsed.hookSpecificOutput.additionalContext).toContain("## ブロック対象（hook）");
    expect(parsed.hookSpecificOutput.additionalContext).toContain("git push");
  });

  it("サブエージェントには、SubagentStart として同じ案内を返す", () => {
    const parsed = JSON.parse(buildOutput("SubagentStart")) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(parsed.hookSpecificOutput.hookEventName).toBe("SubagentStart");
    expect(parsed.hookSpecificOutput.additionalContext).toBe(renderSessionContext());
  });

  it("gitleaks が無いときは、ユーザーへの表示と Claude への案内を足す", () => {
    const parsed = JSON.parse(buildOutput("SessionStart", true)) as {
      systemMessage?: string;
      hookSpecificOutput: { additionalContext: string };
    };
    expect(parsed.systemMessage).toBe(GITLEAKS_MISSING_FOR_USER);
    expect(parsed.systemMessage).toContain("brew install gitleaks");
    expect(parsed.hookSpecificOutput.additionalContext).toContain(renderSessionContext());
    expect(parsed.hookSpecificOutput.additionalContext).toContain(GITLEAKS_MISSING_FOR_CLAUDE);
  });

  it("gitleaks があるときは、表示も案内も足さない", () => {
    const parsed = JSON.parse(buildOutput("SessionStart", false)) as {
      systemMessage?: string;
      hookSpecificOutput: { additionalContext: string };
    };
    expect(parsed.systemMessage).toBeUndefined();
    expect(parsed.hookSpecificOutput.additionalContext).toBe(renderSessionContext());
  });

  it("推奨設定に入っていない項目があるときは、ユーザーへの表示だけを足す（Claude への案内は変えない）", () => {
    const notice = settingsMissingForUser(
      ["sandbox.filesystem.allowRead"],
      "node setup-settings.ts ~/.claude",
    );
    const parsed = JSON.parse(buildOutput("SessionStart", false, notice)) as {
      systemMessage?: string;
      hookSpecificOutput: { additionalContext: string };
    };
    expect(parsed.systemMessage).toBe(notice);
    expect(parsed.hookSpecificOutput.additionalContext).toBe(renderSessionContext());
  });

  it("gitleaks も推奨設定も足りないときは、両方を表示する", () => {
    const notice = settingsMissingForUser(["sandbox.enabled"], "node setup-settings.ts ~/.claude");
    const parsed = JSON.parse(buildOutput("SessionStart", true, notice)) as { systemMessage?: string };
    expect(parsed.systemMessage).toBe(`${GITLEAKS_MISSING_FOR_USER}\n${notice}`);
  });

  it("引数が SubagentStart のときだけ SubagentStart、それ以外は SessionStart", () => {
    expect(parseEvent("SubagentStart")).toBe("SubagentStart");
    expect(parseEvent(undefined)).toBe("SessionStart");
    expect(parseEvent("Stop")).toBe("SessionStart");
  });
});

describe("missingSettingKeys: 推奨設定のうち、settings.json にまだ入っていない項目", () => {
  const recommended = () => structuredClone(RECOMMENDED_SETTINGS) as Record<string, Record<string, unknown>>;

  it("推奨設定がすべて入っていれば、空", () => {
    expect(missingSettingKeys(JSON.stringify(recommended()))).toEqual([]);
  });

  it("後から増えた項目だけが無ければ、そのキーを返す（同じキーは1つにまとめる）", () => {
    const old = recommended();
    delete old.sandbox.filesystem;
    expect(missingSettingKeys(JSON.stringify(old))).toEqual(["sandbox.filesystem.allowRead"]);
  });

  it("settings.json が無い・空なら、推奨設定のキーをすべて返す", () => {
    for (const text of [null, "", "{}"]) {
      const keys = missingSettingKeys(text);
      expect(keys).toContain("permissions.deny");
      expect(keys).toContain("sandbox.enabled");
      expect(keys).toContain("sandbox.filesystem.allowRead");
    }
  });

  it("推奨と違う値にしてある項目は、入れ忘れとして数えない", () => {
    const changed = recommended();
    changed.sandbox.allowUnsandboxedCommands = true;
    expect(missingSettingKeys(JSON.stringify(changed))).toEqual([]);
  });

  it("自分で足した項目があっても、数えない", () => {
    const extra = { ...recommended(), model: "opus", env: { FOO: "1" } };
    expect(missingSettingKeys(JSON.stringify(extra))).toEqual([]);
  });

  it("JSON として読めないときは、空（ここでは知らせない）", () => {
    expect(missingSettingKeys("{ broken")).toEqual([]);
    expect(missingSettingKeys("[]")).toEqual([]);
  });
});

describe("settingsMissingForUser: ユーザーに見せる表示", () => {
  const command = "node ~/.claude/plugins/claude-code-guardrails/src/setup-settings.ts ~/.claude";

  it("足りない項目と、確かめるコマンドと、書き込み方を含む", () => {
    const message = settingsMissingForUser(["sandbox.filesystem.allowRead"], command);
    expect(message).toContain("claude-code-guardrails");
    expect(message).toContain("sandbox.filesystem.allowRead");
    expect(message).toContain(`\`${command}\``);
    expect(message).toContain("--apply");
    expect(message).not.toContain("\n");
  });

  it("項目が多いときは、3件までを挙げて残りは件数で示す", () => {
    const message = settingsMissingForUser(["a", "b", "c", "d", "e"], command);
    expect(message).toContain("a・b・c ほか 2 件");
    expect(message).not.toContain("・d");
  });
});

describe("displayPath: 表示するコマンドの中のパス", () => {
  it("ホームの下は ~ で始める", () => {
    expect(displayPath("/Users/me/.claude", "/Users/me")).toBe("~/.claude");
    expect(displayPath("/Users/me", "/Users/me")).toBe("~");
  });

  it("ホームの外は、そのまま", () => {
    expect(displayPath("/opt/claude/config", "/Users/me")).toBe("/opt/claude/config");
    expect(displayPath("/Users/me2/.claude", "/Users/me")).toBe("/Users/me2/.claude");
  });

  it("空白などシェルが区切る文字があれば、~ にせずクォートする", () => {
    expect(displayPath("/Users/me/My Config", "/Users/me")).toBe("'/Users/me/My Config'");
  });
});
