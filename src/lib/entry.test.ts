import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isEntry } from "./entry.ts";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** この環境に gitleaks があるか（無ければ、実物を使うテストは飛ばす） */
const HAS_GITLEAKS = spawnSync("gitleaks", ["version"], { stdio: "ignore" }).status === 0;

// 見本の値は文字列連結で組み立てる（このファイル自身が検出に引っかからないため）
const TOKEN = ["k9Xw2LmQ", "7pRt4VzN", "c8Yb1HdS", "f6Jg3KaE", "u5Wo0TiM"].join("");
const ENV_LINE = ["NPM_TOKEN", TOKEN].join("=");

describe("isEntry", () => {
  let base: string;
  let real: string;
  let link: string;

  beforeAll(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "entry-")));
    real = path.join(base, "hook.ts");
    link = path.join(base, "link.ts");
    fs.writeFileSync(real, "");
    fs.symlinkSync(real, link);
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  it("起動時のパスがこのモジュールなら入口", () => {
    expect(isEntry(pathToFileURL(real).href, real)).toBe(true);
  });

  it("起動時のパスが symlink でも入口と判定する", () => {
    expect(isEntry(pathToFileURL(real).href, link)).toBe(true);
  });

  it("別のモジュールから import されたときや、起動時のパスが無いときは入口ではない", () => {
    expect(isEntry(pathToFileURL(real).href, path.join(base, "other.ts"))).toBe(false);
    expect(isEntry(pathToFileURL(real).href, undefined)).toBe(false);
  });
});

describe("symlink 経由で起動した hook", () => {
  let base: string;
  let linked: string;

  beforeAll(() => {
    base = fs.mkdtempSync(path.join(os.tmpdir(), "entry-plugin-"));
    linked = path.join(base, "plugin");
    fs.symlinkSync(ROOT, linked);
  });

  afterAll(() => {
    fs.rmSync(base, { recursive: true, force: true });
  });

  const run = (hook: string, input: string, env: NodeJS.ProcessEnv = process.env) =>
    spawnSync(process.execPath, [path.join(linked, "src", hook)], { input, encoding: "utf-8", env });

  it("forbidden-commands が止める（素通しにならない）", () => {
    const r = run(
      "forbidden-commands.ts",
      JSON.stringify({ tool_name: "Bash", tool_input: { command: "git push --force" } }),
    );
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("BLOCKED");
  });

  it.skipIf(!HAS_GITLEAKS)(
    "output-secret-mask が伏せる（gitleaks に渡す設定のファイルを見つけられる）",
    () => {
      const r = run(
        "output-secret-mask.ts",
        JSON.stringify({
          tool_name: "Bash",
          tool_response: { stdout: ENV_LINE, stderr: "", interrupted: false, isImage: false },
        }),
      );
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("[MASKED]");
      expect(r.stdout).not.toContain(TOKEN);
    },
  );

  it("session-context が案内を出す", () => {
    const r = run("session-context.ts", "{}");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("additionalContext");
  });

  it("session-context が、設定ディレクトリの settings.json に足りない推奨設定を知らせる", () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "entry-config-"));
    try {
      fs.writeFileSync(path.join(configDir, "settings.json"), JSON.stringify({ sandbox: { enabled: true } }));
      const r = run("session-context.ts", "{}", { ...process.env, CLAUDE_CONFIG_DIR: configDir });
      expect(r.status).toBe(0);
      const { systemMessage } = JSON.parse(r.stdout) as { systemMessage?: string };
      expect(systemMessage).toContain("推奨設定");
      expect(systemMessage).toContain("setup-settings.ts");
      // サブエージェントの起動時には調べない
      const sub = spawnSync(
        process.execPath,
        [path.join(linked, "src", "session-context.ts"), "SubagentStart"],
        {
          input: "{}",
          encoding: "utf-8",
          env: { ...process.env, CLAUDE_CONFIG_DIR: configDir },
        },
      );
      expect((JSON.parse(sub.stdout) as { systemMessage?: string }).systemMessage).toBeUndefined();
    } finally {
      fs.rmSync(configDir, { recursive: true, force: true });
    }
  });
});
