/**
 * stdin からJSONを読み込む共通ユーティリティ
 *
 * 全hookのエントリポイントで使用する。
 * ロジック層（テスト対象）からI/Oを分離するためのヘルパー。
 */

export function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    const chunks: string[] = [];
    process.stdin.setEncoding("utf-8");
    process.stdin.on("data", (chunk: string) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(chunks.join("")));
  });
}

export function parseStdin<T = Record<string, unknown>>(raw: string): T {
  return JSON.parse(raw) as T;
}
