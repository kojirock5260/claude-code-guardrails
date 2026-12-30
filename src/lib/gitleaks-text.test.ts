import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LEAK_EXIT_CODE } from "./gitleaks.ts";
import { interpretRun, parseSecrets, scanText, textScanArgs } from "./gitleaks-text.ts";

// 見本の値は文字列連結で組み立てる（このファイル自身が検出に引っかからないため）
const AWS_KEY = ["AKIA", "Z7Q2M4X6", "N3P5R7T2"].join("");
const TOKEN = ["k9Xw2LmQ", "7pRt4VzN", "c8Yb1HdS", "f6Jg3KaE", "u5Wo0TiM"].join("");
const ENV_LINE = ["NPM_TOKEN", TOKEN].join("=");

/** gitleaks の既定のルールだけを使う設定 */
const DEFAULT_CONFIG = fileURLToPath(new URL("./gitleaks-default.toml", import.meta.url));

/** この環境に gitleaks があるか（無ければ、実物を使うテストは飛ばす） */
const HAS_GITLEAKS = spawnSync("gitleaks", ["version"], { stdio: "ignore" }).status === 0;

const report = (items: Array<{ RuleID?: string; Secret?: unknown }>) => JSON.stringify(items);

describe("textScanArgs", () => {
  const args = textScanArgs("/plugin/src/lib/gitleaks-default.toml");

  it("標準入力を検査させ、設定を明示して渡す", () => {
    expect(args[0]).toBe("stdin");
    expect(args).toContain("--config=/plugin/src/lib/gitleaks-default.toml");
  });

  it("レポートは標準出力に書かせ、秘密があるときの終了コードをエラーと区別する", () => {
    expect(args).toContain("--report-format=json");
    expect(args).toContain("--report-path=-");
    expect(args).toContain(`--exit-code=${LEAK_EXIT_CODE}`);
    expect(args).not.toContain("--redact");
  });
});

describe("parseSecrets", () => {
  it("値とルール名を取り出す", () => {
    expect(parseSecrets(report([{ RuleID: "generic-api-key", Secret: TOKEN }]))).toEqual([
      { rule: "generic-api-key", value: TOKEN },
    ]);
  });

  it("同じ値は1つにまとめ、長い順に並べる", () => {
    const secrets = parseSecrets(
      report([
        { RuleID: "a", Secret: "short-value" },
        { RuleID: "b", Secret: "a-much-longer-value" },
        { RuleID: "c", Secret: "short-value" },
      ]),
    );
    expect(secrets).toEqual([
      { rule: "b", value: "a-much-longer-value" },
      { rule: "a", value: "short-value" },
    ]);
  });

  it("値が空・文字列でないものは捨てる", () => {
    expect(
      parseSecrets(report([{ RuleID: "a", Secret: "" }, { RuleID: "b" }, { RuleID: "c", Secret: 1 }])),
    ).toEqual([]);
  });

  it("配列でないレポートはエラー", () => {
    expect(() => parseSecrets("{}")).toThrow();
    expect(() => parseSecrets("not json")).toThrow();
  });
});

describe("interpretRun", () => {
  it("終了コード 0 は、秘密なし", () => {
    expect(interpretRun(0, "[]")).toEqual([]);
  });

  it("秘密があるときの終了コードなら、レポートから値を取り出す", () => {
    expect(interpretRun(LEAK_EXIT_CODE, report([{ RuleID: "a", Secret: TOKEN }]))).toEqual([
      { rule: "a", value: TOKEN },
    ]);
  });

  it("レポートを読めない・エラーで終わった・起動できなかったときは、検査できなかった扱い", () => {
    expect(interpretRun(LEAK_EXIT_CODE, "")).toBeNull();
    expect(interpretRun(1, "")).toBeNull();
    expect(interpretRun(null, "")).toBeNull();
  });
});

describe("scanText: 実際の gitleaks", () => {
  it.skipIf(HAS_GITLEAKS)("gitleaks が無い環境では、検査できなかった扱い", () => {
    expect(scanText(ENV_LINE, DEFAULT_CONFIG)).toBeNull();
  });

  describe.skipIf(!HAS_GITLEAKS)("gitleaks がある環境", () => {
    it("名前に手がかりのある変数の値を見つける", () => {
      expect(scanText(`HOME=/Users/x\n${ENV_LINE}\nPATH=/usr/bin\n`, DEFAULT_CONFIG)).toEqual([
        { rule: "generic-api-key", value: TOKEN },
      ]);
    });

    it("形で分かるトークンは、名前に手がかりが無くても見つける", () => {
      expect(scanText(`X=${AWS_KEY}\n`, DEFAULT_CONFIG)).toEqual([
        { rule: "aws-access-token", value: AWS_KEY },
      ]);
    });

    it("秘密の無い文字列では、何も見つけない", () => {
      expect(scanText("HOME=/Users/x\nPATH=/usr/bin:/bin\n", DEFAULT_CONFIG)).toEqual([]);
    });

    it("環境変数で別の設定を指しても、渡した設定で検査する", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-config-"));
      const config = path.join(dir, "empty.toml");
      fs.writeFileSync(config, "[[rules]]\nid = \"never\"\nregex = '''zzzz-never-matches'''\n");
      const before = process.env.GITLEAKS_CONFIG;
      process.env.GITLEAKS_CONFIG = config;
      try {
        expect(scanText(ENV_LINE, DEFAULT_CONFIG)).toEqual([{ rule: "generic-api-key", value: TOKEN }]);
      } finally {
        if (before === undefined) delete process.env.GITLEAKS_CONFIG;
        else process.env.GITLEAKS_CONFIG = before;
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("設定を読めないときは、検査できなかった扱い", () => {
      expect(scanText(ENV_LINE, path.join(os.tmpdir(), "no-such-dir", "none.toml"))).toBeNull();
    });
  });
});
