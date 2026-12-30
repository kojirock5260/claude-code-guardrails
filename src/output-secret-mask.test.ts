import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { Secret } from "./lib/gitleaks-text.ts";
import {
  decide,
  MASK,
  maskText,
  NOTE_FOR_CLAUDE,
  scanOutput,
  WHOLE_OUTPUT_MASKED,
} from "./output-secret-mask.ts";

// 見本の値は文字列連結で組み立てる（このファイル自身が検出に引っかからないため）
const AWS_KEY = ["AKIA", "Z7Q2M4X6", "N3P5R7T2"].join("");
const TOKEN = ["k9Xw2LmQ", "7pRt4VzN", "c8Yb1HdS", "f6Jg3KaE", "u5Wo0TiM"].join("");
const ENV_LINE = ["NPM_TOKEN", TOKEN].join("=");

/** この環境に gitleaks があるか（無ければ、実物を使うテストは飛ばす） */
const HAS_GITLEAKS = spawnSync("gitleaks", ["version"], { stdio: "ignore" }).status === 0;

/** 実機の Bash の tool_response と同じ形（2.1.352 で確認） */
const response = (stdout: string, stderr = "") => ({
  stdout,
  stderr,
  interrupted: false,
  isImage: false,
  noOutputExpected: false,
});

const input = (tool_response: unknown, tool_name = "Bash") => JSON.stringify({ tool_name, tool_response });

/** 決まった値を返す、作り物の検査 */
const found =
  (...secrets: Secret[]) =>
  () =>
    secrets;

const parsed = (output: string | null) =>
  JSON.parse(output ?? "null") as {
    systemMessage: string;
    hookSpecificOutput: {
      hookEventName: string;
      additionalContext: string;
      updatedToolOutput: Record<string, unknown>;
    };
  };

describe("maskText", () => {
  it("同じ値を、出力のどこにあっても置き換える", () => {
    const r = maskText(`${ENV_LINE}\nagain ${TOKEN}\n`, [{ rule: "generic-api-key", value: TOKEN }]);
    expect(r).toEqual({ text: `NPM_TOKEN=${MASK}\nagain ${MASK}\n`, count: 2 });
  });

  it("長い順に並んだ値なら、短い値が長い値の一部でも、長い値を丸ごと置き換える", () => {
    const secrets: Secret[] = [
      { rule: "b", value: "abcdef-ghijkl" },
      { rule: "a", value: "abcdef" },
    ];
    expect(maskText("x=abcdef-ghijkl y=abcdef", secrets).text).toBe(`x=${MASK} y=${MASK}`);
  });

  it("値が無ければ、そのまま返す", () => {
    expect(maskText("hello", [{ rule: "a", value: TOKEN }])).toEqual({ text: "hello", count: 0 });
    expect(maskText("hello", [])).toEqual({ text: "hello", count: 0 });
  });
});

describe("decide", () => {
  it("秘密があれば、値を伏せた出力と、Claude への案内・ユーザーへの表示を返す", () => {
    const out = parsed(
      decide(
        input(response(`HOME=/Users/x\n${ENV_LINE}\n`)),
        found({ rule: "generic-api-key", value: TOKEN }),
      ),
    );
    expect(out.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(out.hookSpecificOutput.updatedToolOutput).toEqual(response(`HOME=/Users/x\nNPM_TOKEN=${MASK}\n`));
    expect(out.hookSpecificOutput.additionalContext).toBe(NOTE_FOR_CLAUDE);
    expect(out.systemMessage).toContain("generic-api-key");
    expect(JSON.stringify(out)).not.toContain(TOKEN);
  });

  it("stderr も検査し、同じ値を両方で伏せる", () => {
    const seen: string[] = [];
    const out = parsed(
      decide(input(response(`out ${TOKEN}`, `err ${TOKEN}`)), (text) => {
        seen.push(text);
        return [{ rule: "a", value: TOKEN }];
      }),
    );
    expect(seen).toEqual([`out ${TOKEN}\nerr ${TOKEN}`]);
    expect(out.hookSpecificOutput.updatedToolOutput).toEqual(response(`out ${MASK}`, `err ${MASK}`));
  });

  it("gitleaks が見つけた値が出力にそのままの形で無いときは、全体を伏せる", () => {
    const out = parsed(decide(input(response("encoded-output", "warn")), found({ rule: "a", value: TOKEN })));
    expect(out.hookSpecificOutput.updatedToolOutput).toEqual(response(WHOLE_OUTPUT_MASKED));
  });

  it("秘密が無い・検査できなかった出力は、そのまま通す", () => {
    expect(decide(input(response("hello")), found())).toBeNull();
    expect(decide(input(response(ENV_LINE)), () => null)).toBeNull();
  });

  it("Bash 以外・画像の出力・空の出力・読めない入力は、検査せずに通す", () => {
    const scan = () => {
      throw new Error("検査してはいけない");
    };
    expect(decide(input(response(ENV_LINE), "Read"), scan)).toBeNull();
    expect(decide(input({ ...response(ENV_LINE), isImage: true }), scan)).toBeNull();
    expect(decide(input(response("  \n")), scan)).toBeNull();
    expect(decide(input("plain text"), scan)).toBeNull();
    expect(decide(input(undefined), scan)).toBeNull();
    expect(decide("{ not json", scan)).toBeNull();
    expect(decide("", scan)).toBeNull();
  });
});

describe("scanOutput: 実際の gitleaks", () => {
  it.skipIf(HAS_GITLEAKS)("gitleaks が無い環境では検査できず、出力をそのまま通す", () => {
    expect(scanOutput(ENV_LINE)).toBeNull();
    expect(decide(input(response(ENV_LINE)))).toBeNull();
  });

  describe.skipIf(!HAS_GITLEAKS)("gitleaks がある環境", () => {
    it("env の出力から、名前に手がかりのある変数の値を見つける", () => {
      expect(scanOutput(`HOME=/Users/x\n${ENV_LINE}\nPATH=/usr/bin\n`)).toEqual([
        { rule: "generic-api-key", value: TOKEN },
      ]);
    });

    it("秘密の無い出力では、何も見つけない", () => {
      expect(scanOutput("HOME=/Users/x\nPATH=/usr/bin:/bin\n")).toEqual([]);
    });

    it("stdin の JSON から、値を伏せた出力までを通しで作る", () => {
      const output = decide(input(response(`${ENV_LINE}\nagain ${TOKEN}\nwarn: key ${AWS_KEY}\n`)));
      expect(output).not.toContain(TOKEN);
      expect(output).not.toContain(AWS_KEY);
      expect(parsed(output).hookSpecificOutput.updatedToolOutput.stdout).toBe(
        `NPM_TOKEN=${MASK}\nagain ${MASK}\nwarn: key ${MASK}\n`,
      );
    });
  });
});
