import { describe, expect, it } from "vitest";
import { parseArgs, planSetup } from "../setup-settings.ts";
import { mergeSettings, RECOMMENDED_SETTINGS, renderChanges } from "./recommended.ts";

describe("mergeSettings", () => {
  it("空の設定には推奨設定をそのまま足す", () => {
    const { settings, changes } = mergeSettings({});
    expect(settings).toEqual(RECOMMENDED_SETTINGS);
    expect(changes.every((c) => c.kind === "add")).toBe(true);
  });

  it("既存の配列には無いものだけを末尾に足し、既存の要素は残す", () => {
    const current = { permissions: { deny: ["Bash(rm -rf *)", "Read(~/**/.env)"] } };
    const { settings, changes } = mergeSettings(current, {
      permissions: { deny: ["Read(~/**/.env)", "Read(~/**/.aws/**)"] },
    });
    expect(settings.permissions).toEqual({
      deny: ["Bash(rm -rf *)", "Read(~/**/.env)", "Read(~/**/.aws/**)"],
    });
    expect(changes).toEqual([
      { kind: "add", key: "permissions.deny", value: JSON.stringify("Read(~/**/.aws/**)") },
    ]);
  });

  it("推奨と違う既存の値は書き換えず、keep として知らせる", () => {
    const { settings, changes } = mergeSettings(
      { sandbox: { enabled: false } },
      { sandbox: { enabled: true } },
    );
    expect(settings.sandbox).toEqual({ enabled: false });
    expect(changes).toEqual([{ kind: "keep", key: "sandbox.enabled", value: "false", recommended: "true" }]);
  });

  it("推奨に無いキーには触れない", () => {
    const current = { model: "opus", hooks: { Stop: [] }, permissions: { allow: ["Bash(ls)"] } };
    const { settings } = mergeSettings(current);
    expect(settings.model).toBe("opus");
    expect(settings.hooks).toEqual({ Stop: [] });
    expect((settings.permissions as Record<string, unknown>).allow).toEqual(["Bash(ls)"]);
  });

  it("利用者がゆるめた設定（allow の項目、allowUnsandboxedCommands: true）は書き換えず、違いを知らせる", () => {
    const current = {
      permissions: { allow: ["Bash(npm test)"] },
      sandbox: { allowUnsandboxedCommands: true },
    };
    const { settings, changes } = mergeSettings(current);
    expect((settings.permissions as Record<string, unknown>).allow).toEqual(["Bash(npm test)"]);
    expect((settings.sandbox as Record<string, unknown>).allowUnsandboxedCommands).toBe(true);
    expect(changes).toContainEqual({
      kind: "keep",
      key: "sandbox.allowUnsandboxedCommands",
      value: "true",
      recommended: "false",
    });
  });

  it("元のオブジェクトは変更しない", () => {
    const current = { permissions: { deny: ["Bash(rm -rf *)"] } };
    mergeSettings(current);
    expect(current).toEqual({ permissions: { deny: ["Bash(rm -rf *)"] } });
  });

  it("推奨設定がすべて入っていれば変更は無い", () => {
    const { changes } = mergeSettings(structuredClone(RECOMMENDED_SETTINGS));
    expect(changes).toEqual([]);
  });

  it("変更を表示用の行にする", () => {
    expect(
      renderChanges([
        { kind: "add", key: "sandbox.enabled", value: "true" },
        { kind: "keep", key: "sandbox.enabled", value: "false", recommended: "true" },
      ]),
    ).toEqual(["+ sandbox.enabled: true", "! sandbox.enabled: 既存の false を残します（推奨は true）"]);
  });
});

describe("推奨設定の中身", () => {
  it("秘密ファイルの Read と Edit の deny は ~/ 起点（作業ディレクトリの外にも効く）", () => {
    const deny = RECOMMENDED_SETTINGS.permissions.deny;
    expect(deny).toContain("Read(~/**/.env)");
    expect(deny).toContain("Edit(~/**/.env)");
    expect(deny).toContain("Read(~/**/id_ed25519)");
    expect(deny.every((r) => /^(?:Read|Edit)\(~\//.test(r))).toBe(true);
  });

  it("確認なしで通す設定は足さない（auto-allow は Claude Code の既定の false に任せ、allow は空のまま）", () => {
    expect(RECOMMENDED_SETTINGS.sandbox).not.toHaveProperty("autoAllowBashIfSandboxed");
    expect(Object.keys(RECOMMENDED_SETTINGS.permissions)).toEqual([
      "deny",
      "ask",
      "disableBypassPermissionsMode",
    ]);
  });

  it("審査をしない bypassPermissions モードには、入れなくする", () => {
    expect(RECOMMENDED_SETTINGS.permissions.disableBypassPermissionsMode).toBe("disable");
    expect(mergeSettings({ permissions: { deny: [] } }).changes).toContainEqual({
      kind: "add",
      key: "permissions.disableBypassPermissionsMode",
      value: JSON.stringify("disable"),
    });
  });

  it("sandbox の抜け道を閉じ、git の通信と gh と docker と mmdc は sandbox の外で動かす", () => {
    expect(RECOMMENDED_SETTINGS.sandbox.enabled).toBe(true);
    expect(RECOMMENDED_SETTINGS.sandbox.allowUnsandboxedCommands).toBe(false);
    expect(RECOMMENDED_SETTINGS.sandbox.excludedCommands).toEqual([
      "git push *",
      "git pull *",
      "git fetch *",
      "git clone *",
      "gh *",
      "docker *",
      "mmdc *",
    ]);
  });

  it("commit の署名のため、gpg-agent と keyboxd のソケットだけを sandbox の中から使えるようにする", () => {
    expect(RECOMMENDED_SETTINGS.sandbox.network.allowUnixSockets).toEqual([
      "~/.gnupg/S.gpg-agent",
      "~/.gnupg/S.keyboxd",
    ]);
  });

  it("commit の署名のため、gpg の設定と公開鍵だけを sandbox の中から読めるようにする（~/.gnupg ごとは許さない）", () => {
    const allowRead = RECOMMENDED_SETTINGS.sandbox.filesystem.allowRead;
    expect(allowRead).toEqual(["~/.gnupg/gpg.conf", "~/.gnupg/common.conf", "~/.gnupg/pubring.kbx"]);
    expect(allowRead.some((p) => /private-keys|revocs|\.gnupg\/?$|\*/.test(p))).toBe(false);
  });
});

describe("parseArgs", () => {
  it("設定ディレクトリを絶対パスにし、--apply の有無を読む", () => {
    expect(parseArgs(["/x/conf"], "/home/u", "/w")).toEqual({ dir: "/x/conf", apply: false });
    expect(parseArgs(["/x/conf", "--apply"], "/home/u", "/w")).toEqual({ dir: "/x/conf", apply: true });
    expect(parseArgs(["--apply", "/x/conf"], "/home/u", "/w")).toEqual({ dir: "/x/conf", apply: true });
  });

  it("~ はホーム、相対パスは作業ディレクトリを起点にする", () => {
    expect(parseArgs(["~/.claude-personal"], "/home/u", "/w")).toEqual({
      dir: "/home/u/.claude-personal",
      apply: false,
    });
    expect(parseArgs(["conf"], "/home/u", "/w")).toEqual({ dir: "/w/conf", apply: false });
  });

  it("ディレクトリが無い・2つ以上・知らないオプションはエラーにする（既定のディレクトリは使わない）", () => {
    expect("error" in parseArgs([], "/home/u", "/w")).toBe(true);
    expect("error" in parseArgs(["--apply"], "/home/u", "/w")).toBe(true);
    expect("error" in parseArgs(["/a", "/b"], "/home/u", "/w")).toBe(true);
    expect("error" in parseArgs(["/a", "--aply"], "/home/u", "/w")).toBe(true);
  });
});

describe("planSetup", () => {
  it("ファイルが無い・空なら推奨設定だけの内容にする", () => {
    for (const text of [null, "", "  \n"]) {
      const plan = planSetup(text);
      expect("error" in plan).toBe(false);
      if (!("error" in plan)) expect(plan.settings).toEqual(RECOMMENDED_SETTINGS);
    }
  });

  it("JSON として読めない・オブジェクトでないときはエラーにする（書き込まない）", () => {
    expect("error" in planSetup("{ not json")).toBe(true);
    expect("error" in planSetup("[]")).toBe(true);
    expect("error" in planSetup("1")).toBe(true);
  });
});
