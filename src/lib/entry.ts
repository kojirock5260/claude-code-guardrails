/**
 * このモジュールが node に直接実行された入口かどうか
 *
 * hook は `node path/to/hook.ts` で直接実行されるが、テストや他モジュールからも import される。
 * import されたときに main() が走らないよう、各 hook の末尾で `if (isEntry(import.meta.url)) main();` とする。
 * CommonJS の `require.main === module` に相当する。
 *
 * node は入口のモジュールの symlink を解決するので、import.meta.url は実体のパスになる。起動時のパス（argv[1]）は
 * symlink のままなので、両方を実体のパスにそろえて比べる。そろえないと、設定ディレクトリを symlink で置いている
 * 環境では入口と判定されず、hook が何もせずに exit 0 で終わる（すべて素通しになる）。
 */
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";

export function isEntry(importMetaUrl: string, argv1: string | undefined = process.argv[1]): boolean {
  if (!argv1) return false;
  try {
    return fs.realpathSync(fileURLToPath(importMetaUrl)) === fs.realpathSync(argv1);
  } catch {
    return false;
  }
}
