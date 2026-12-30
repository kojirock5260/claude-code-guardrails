/**
 * 推奨設定（sandbox と permissions）と、既存の settings.json への混ぜ方
 *
 * plugin からは sandbox も permissions も設定できないので、ユーザーが自分で実行するスクリプト
 * （src/setup-settings.ts）がこの設定を settings.json に足す。ここは純粋関数のみ。
 *
 * 役割の分担:
 *   - permissions の Read / Edit の deny: Read・Edit などのツールから秘密ファイルを守る。
 *     Read の deny は sandbox の denyRead にも自動で加わるので、Bash とその子プロセスからの読み取りも OS が止める
 *   - sandbox: Bash のファイル・ネットワークへのアクセスを OS のレベルで絞る
 *   - auto モードの審査: sandbox は作業ディレクトリの中の書き込みを許すので、中で何を実行するかは Claude Code
 *     本体の審査が受け持つ。審査なしで通すコマンド（permissions.allow）は足さない。審査をしない
 *     bypassPermissions モードには、入れなくする
 */

/** secret.json / secrets.yaml のような名前の拡張子（.key は *.key で止まるので除く） */
const SECRET_NAME_EXTS = ["json", "yaml", "yml", "txt", "env", "ini", "cfg", "conf"];
/** password.txt / passwords.json のような名前の拡張子 */
const PASSWORD_NAME_EXTS = ["json", "yaml", "yml", "txt", "csv", "ini", "conf", "env"];

/**
 * 秘密ファイルのパターン（~/ 起点なので、作業ディレクトリの外にも効く）
 *
 * permissions のパターンは {json,yaml} のようなまとめ書きができないので、拡張子ごとに並べる。
 */
const SECRET_PATTERNS = [
  "~/**/.env",
  "~/**/.env.*",
  "~/**/.envrc",
  "~/**/env.php",
  "~/**/.aws/**",
  "~/**/*credentials",
  "~/**/aws-credentials.*",
  "~/**/*.pem",
  "~/**/*.key",
  "~/**/*.crt",
  "~/**/*.p12",
  "~/**/id_rsa",
  "~/**/id_ed25519",
  "~/**/id_ecdsa",
  "~/**/id_dsa",
  "~/**/secrets/**",
  "~/**/*.secret",
  ...SECRET_NAME_EXTS.flatMap((e) => [`~/**/secret.${e}`, `~/**/secrets.${e}`]),
  "~/**/*.password",
  ...PASSWORD_NAME_EXTS.flatMap((e) => [`~/**/password.${e}`, `~/**/passwords.${e}`]),
  "~/**/.htpasswd",
  "~/**/auth.json",
  "~/**/oauth-*.json",
];

/**
 * 推奨設定
 *
 * - disableBypassPermissionsMode: "disable" で、--dangerously-skip-permissions を付けて起動しても、
 *   bypassPermissions モードでは始まらない。このモードは auto モードの審査をせず、sandbox が許可していない
 *   接続先にもそのままつながる
 * - autoAllowBashIfSandboxed は書かない。Claude Code v2.1.324 から既定が false で、sandbox の中のコマンドにも
 *   auto モードの審査が通る（v2.1.345 からは、auto モードではこの設定自体が効かない）
 * - allowUnsandboxedCommands: false で、sandbox で失敗したコマンドを sandbox の外で再実行する抜け道を閉じる
 * - git の通信は excludedCommands で sandbox の外に出す（sandbox の中の ssh は、macOS ではつながらず、
 *   Linux では秘密鍵を読めないので認証できない）
 * - gh も sandbox の外に出す（macOS の sandbox では Go 製の CLI が TLS の検証に失敗しうると公式ドキュメントにある）
 * - docker も sandbox の外に出す（sandbox の中からは docker のソケットにつなげない）。`-v` でホームをマウントすると
 *   秘密ファイルを読めるので、auto モードの審査が歯止めになる
 * - mmdc も sandbox の外に出す（起動するヘッドレス Chromium が、sandbox の中では Mach ポートを登録できない）。
 *   -p の puppeteer の設定で起動するプログラムを差し替えられ、-o でプロジェクトの外にも書けるので、auto モードの
 *   審査が歯止めになる
 * - gpg-agent のソケットは allowUnixSockets で許す（commit の署名で gpg が agent につなぐ。つなげないと gpg は
 *   agent を起動しようとし、~/.gnupg にロックファイルを作れずに失敗する）。commit は sandbox の中に残るので、
 *   pre-commit などの git の hook も sandbox の中で動く。agent は sandbox の中からは起動できない
 * - keyboxd のソケットも許す（GnuPG 2.4 の use-keyboxd では、gpg が公開鍵を keyboxd から読む）。keyboxd が扱うのは
 *   公開鍵だけで、秘密鍵は持たない。agent と同じく、sandbox の中からは起動できない
 * - gpg の設定（gpg.conf・common.conf）と公開鍵（pubring.kbx）は filesystem.allowRead で読めるようにする。
 *   Claude Code v2.1.341 から、sandbox は ~/.gnupg を既定で隠す。読めないと、gpg は署名に使う鍵を見つけられず、
 *   use-keyboxd の設定（common.conf）にも気づけない。~/.gnupg ごとは許さない（秘密鍵と失効証明書は隠したまま）
 *
 * excludedCommands で sandbox の外に出るのは、1回の呼び出しのコマンドがすべて当たるときだけ。&& ; | で
 * 他のコマンドとつないだ呼び出しや、cd・git -C・$(...)・ファイルへのリダイレクトを含む呼び出しは sandbox の
 * 中で動き、ssh や docker が失敗する。単独で呼ぶよう session-context が案内する。
 * sandbox の外で動くコマンドは、auto モードの審査が歯止めになる。
 */
export const RECOMMENDED_SETTINGS = {
  permissions: {
    deny: [...SECRET_PATTERNS.map((p) => `Read(${p})`), ...SECRET_PATTERNS.map((p) => `Edit(${p})`)],
    // Claude の振る舞いを変えるファイルは、書き換える前に確認を出す（auto モードでも出る）
    ask: ["Edit(~/**/CLAUDE.md)", "Edit(~/**/.claude/skills/**)"],
    disableBypassPermissionsMode: "disable",
  },
  sandbox: {
    enabled: true,
    allowUnsandboxedCommands: false,
    excludedCommands: [
      "git push *",
      "git pull *",
      "git fetch *",
      "git clone *",
      "gh *",
      "docker *",
      "mmdc *",
    ],
    filesystem: {
      allowRead: ["~/.gnupg/gpg.conf", "~/.gnupg/common.conf", "~/.gnupg/pubring.kbx"],
    },
    network: {
      allowUnixSockets: ["~/.gnupg/S.gpg-agent", "~/.gnupg/S.keyboxd"],
    },
  },
};

/** 混ぜたときの変更 1 件 */
export interface Change {
  /** add: 足した / keep: 既存の値が推奨と違うので残した */
  kind: "add" | "keep";
  /** 対象のキー（permissions.deny のようなドット区切り） */
  key: string;
  /** add なら足した値、keep なら残した既存の値（JSON） */
  value: string;
  /** keep のときの推奨値（JSON） */
  recommended?: string;
}

type JsonObject = Record<string, unknown>;

function isObject(v: unknown): v is JsonObject {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 既存の設定に推奨設定を混ぜる（既存の値は壊さない）
 *
 *   - 配列: 無い要素だけを末尾に足す
 *   - オブジェクト: 中を同じ規則で混ぜる
 *   - それ以外（真偽値など）: キーが無ければ足す。既存の値が違えば残して keep として知らせる
 *
 * current は変更せず、混ぜた結果を新しいオブジェクトで返す。
 */
export function mergeSettings(
  current: JsonObject,
  recommended: JsonObject = RECOMMENDED_SETTINGS,
): { settings: JsonObject; changes: Change[] } {
  const settings = structuredClone(current);
  const changes: Change[] = [];
  mergeInto(settings, recommended, "", changes);
  return { settings, changes };
}

function mergeInto(target: JsonObject, source: JsonObject, prefix: string, changes: Change[]): void {
  for (const [k, want] of Object.entries(source)) {
    const key = prefix ? `${prefix}.${k}` : k;
    const have = target[k];
    if (have === undefined) {
      if (isObject(want)) {
        const created: JsonObject = {};
        target[k] = created;
        mergeInto(created, want, key, changes);
      } else {
        target[k] = structuredClone(want);
        for (const x of Array.isArray(want) ? want : [want]) {
          changes.push({ kind: "add", key, value: JSON.stringify(x) });
        }
      }
      continue;
    }
    if (Array.isArray(want) && Array.isArray(have)) {
      const seen = new Set(have.map((x) => JSON.stringify(x)));
      for (const x of want) {
        if (seen.has(JSON.stringify(x))) continue;
        have.push(structuredClone(x));
        changes.push({ kind: "add", key, value: JSON.stringify(x) });
      }
      continue;
    }
    if (isObject(want) && isObject(have)) {
      mergeInto(have, want, key, changes);
      continue;
    }
    if (JSON.stringify(have) !== JSON.stringify(want)) {
      changes.push({ kind: "keep", key, value: JSON.stringify(have), recommended: JSON.stringify(want) });
    }
  }
}

/** 変更の一覧を表示用の行にする */
export function renderChanges(changes: Change[]): string[] {
  return changes.map((c) =>
    c.kind === "add"
      ? `+ ${c.key}: ${c.value}`
      : `! ${c.key}: 既存の ${c.value} を残します（推奨は ${c.recommended}）`,
  );
}
