import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import type { Secret } from "./lib/gitleaks-text.ts";
import { check, scanPrompt } from "./prompt-check.ts";

// 見本の値は文字列連結で組み立てる（このファイル自身が検出に引っかからないため）
const join = (...parts: string[]): string => parts.join("");
const AWS_KEY = join("AKIA", "Z7Q2M4X6", "N3P5R7T2");
const GITHUB_TOKEN = join("ghp_", "Ab3dEf7hIj9kLm1nOp5qRs2tUv8wXy4zAb6c");
const RANDOM_VALUE = join("q8Zr2Vx9", "LmT4pWk7", "Ns3Yb6Hd", "1Jf5Gc0A");

/** この環境に gitleaks があるか（無ければ、実物を使うテストは飛ばす） */
const HAS_GITLEAKS = spawnSync("gitleaks", ["version"], { stdio: "ignore" }).status === 0;

/** 決まった値を返す、作り物の検査 */
const found =
  (...secrets: Secret[]) =>
  () =>
    secrets;

const PASS = { blocked: false, message: "" };

describe("check", () => {
  it("秘密らしき文字列があればブロックし、ルール名を並べる", () => {
    const r = check(
      "このキーで試して",
      found({ rule: "aws-access-token", value: AWS_KEY }, { rule: "github-pat", value: GITHUB_TOKEN }),
    );
    expect(r.blocked).toBe(true);
    expect(r.message).toContain("BLOCKED");
    expect(r.message).toContain("aws-access-token");
    expect(r.message).toContain("github-pat");
  });

  it("メッセージには先頭4文字と長さだけを出し、秘密そのものを含めない", () => {
    const r = check(AWS_KEY, found({ rule: "aws-access-token", value: AWS_KEY }));
    expect(r.message).not.toContain(AWS_KEY);
    expect(r.message).toContain(`${AWS_KEY.slice(0, 4)}…（${AWS_KEY.length}文字）`);
  });

  it("短い値は、先頭も出さずに伏せる", () => {
    const r = check("x", found({ rule: "a", value: "Ab3dEf7h" }));
    expect(r.message).toContain("a: ****");
    expect(r.message).not.toContain("Ab3d");
  });

  it("取り除いて送り直すよう促す", () => {
    expect(check("x", found({ rule: "a", value: AWS_KEY })).message).toContain("もう一度送ってください");
  });

  it("秘密が無ければ通す", () => {
    expect(check("この関数のテストを書いて", found())).toEqual(PASS);
  });

  it("検査できなかったときは通す", () => {
    expect(check(`このキーで試して: ${AWS_KEY}`, () => null)).toEqual(PASS);
  });

  it("空のプロンプトは、検査せずに通す", () => {
    const scan = () => {
      throw new Error("検査してはいけない");
    };
    expect(check("", scan)).toEqual(PASS);
    expect(check("  \n", scan)).toEqual(PASS);
  });
});

describe("check: 実際の gitleaks", () => {
  it.skipIf(HAS_GITLEAKS)("gitleaks が無い環境では検査できず、プロンプトを通す", () => {
    expect(scanPrompt(AWS_KEY)).toBeNull();
    expect(check(`このキーで試して: ${AWS_KEY}`)).toEqual(PASS);
  });

  describe.skipIf(!HAS_GITLEAKS)("gitleaks がある環境", () => {
    const rules = (text: string) => (scanPrompt(text) ?? []).map((s) => s.rule);

    it("形で分かるトークンを、文の中から見つけて止める", () => {
      const r = check(`このキーで試して: ${AWS_KEY}\nだめなら ${GITHUB_TOKEN} で`);
      expect(r.blocked).toBe(true);
      expect(r.message).toContain("aws-access-token");
      expect(r.message).toContain("github-pat");
      expect(r.message).not.toContain(AWS_KEY);
      expect(r.message).not.toContain(GITHUB_TOKEN);
    });

    it("名前に秘密を示す語があり、値が生成されたものなら止める", () => {
      for (const text of [
        join("API_SECRET", '="', RANDOM_VALUE, '"'),
        join("export DB_PASSWORD", "=", RANDOM_VALUE),
        join("本番の token は ACCESS_TOKEN", "=", RANDOM_VALUE, " です"),
      ]) {
        expect(rules(text)).toEqual(["generic-api-key"]);
      }
    });

    it("パスワード入りの接続 URL を止める", () => {
      for (const text of [
        join("postgres://admin:", RANDOM_VALUE, "@db.example.com:5432/app"),
        join("DATABASE_URL=mysql://root:", RANDOM_VALUE, "@10.0.0.5:3306/app"),
        join("本番は redis://default:", RANDOM_VALUE, "@cache.example.com:6379 です"),
      ]) {
        expect(scanPrompt(text)).toEqual([{ rule: "url-password", value: RANDOM_VALUE }]);
      }
    });

    it("接続 URL のパスワードが見本なら通す", () => {
      for (const text of [
        "postgres://user:password@localhost:5432/db に接続する設定を書いて",
        "postgres://postgres:postgres@localhost:5432/app",
        "mysql://user:<password>@localhost/db",
        join("redis://user:", "$", "{REDIS_PASSWORD}", "@localhost:6379"),
      ]) {
        expect(check(text)).toEqual(PASS);
      }
    });

    it("認証情報の無い URL は通す", () => {
      for (const text of [
        "https://example.com/path?x=1 と redis://localhost:6379/0 を見て",
        "http://localhost:3000?email=taro.yamada1984@example.com を開いて",
        "ssh://git@github.com:22/org/repo.git を clone して",
      ]) {
        expect(check(text)).toEqual(PASS);
      }
    });

    it("秘密の無い、ふつうのプロンプトは通す", () => {
      for (const text of [
        "この関数のテストを書いて",
        join("API_KEY", "=", "your-api-key-here を .env.example に足して"),
        join("const secret = process.env.", "JWT_SECRET", "; を読むように直して"),
        join('curl -H "x-api-key: $', "ANTHROPIC_API_KEY", '" https://api.example.com/v1/x を足して'),
        "commit 23a04480d5a0464d528d212a825674611df6ca61 を見て、何を変えたか教えて",
        "id は 550e8400-e29b-41d4-a716-446655440000 を使って",
        join("env:\n  NPM_TOKEN: $", "{{ secrets.NPM_TOKEN }}"),
      ]) {
        expect(check(text)).toEqual(PASS);
      }
    });
  });
});
