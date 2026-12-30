/**
 * hooks/hooks.json と実装の対応
 *
 * hook のスクリプトのパスが違っていると、その hook は起動に失敗する。onFailure が "block" でない hook は、
 * 起動に失敗しても操作がそのまま通るので、パスの間違いは黙って素通しになる。
 */
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

interface Handler {
  type: string;
  command: string;
  onFailure?: string;
}

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const config = JSON.parse(fs.readFileSync(`${ROOT}hooks/hooks.json`, "utf-8")) as {
  hooks: Record<string, Array<{ matcher?: string; hooks: Handler[] }>>;
};
const handlers = Object.values(config.hooks).flatMap((groups) => groups.flatMap((g) => g.hooks));

/** command の中の、plugin のルートからのスクリプトのパス */
const scriptOf = (h: Handler) => /\$\{CLAUDE_PLUGIN_ROOT\}\/([^"\s]+)/.exec(h.command)?.[1];

describe("hooks.json", () => {
  it("すべての hook が、実在するスクリプトを指す", () => {
    expect(handlers.length).toBeGreaterThan(0);
    for (const h of handlers) {
      const script = scriptOf(h);
      expect(script).toBeDefined();
      expect(fs.existsSync(`${ROOT}${script}`)).toBe(true);
    }
  });

  it("session-context は、親の会話とサブエージェントの両方に登録し、登録したイベント名を引数で渡す", () => {
    for (const [event, arg] of [
      ["SessionStart", ""],
      ["SubagentStart", " SubagentStart"],
    ] as const) {
      const commands = (config.hooks[event] ?? []).flatMap((g) => g.hooks).map((h) => h.command);
      expect(commands).toEqual([`node "\${CLAUDE_PLUGIN_ROOT}/src/session-context.ts"${arg}`]);
    }
  });

  it("Bash の実行前に、forbidden-commands・commit-secret-check・push-secret-check を動かす", () => {
    const bash = (config.hooks.PreToolUse ?? []).filter((g) => g.matcher === "Bash").flatMap((g) => g.hooks);
    expect(bash.map(scriptOf)).toEqual([
      "src/forbidden-commands.ts",
      "src/commit-secret-check.ts",
      "src/push-secret-check.ts",
    ]);
  });

  it("Bash の実行後に、output-secret-mask を動かす", () => {
    const bash = (config.hooks.PostToolUse ?? []).filter((g) => g.matcher === "Bash").flatMap((g) => g.hooks);
    expect(bash.map(scriptOf)).toEqual(["src/output-secret-mask.ts"]);
  });

  it("fail-closed の forbidden-commands だけが、起動できないときも止める（onFailure: block）", () => {
    const blocking = handlers.filter((h) => h.onFailure === "block").map(scriptOf);
    expect(blocking).toEqual(["src/forbidden-commands.ts"]);
  });
});
