/** hookの判定結果 */
export interface CheckResult {
  blocked: boolean;
  message: string;
}

/** PreToolUse hookのstdin JSON構造 */
export interface ToolUseInput {
  tool_name: string;
  tool_input: Record<string, string>;
  session_id?: string;
  /** ツール呼び出し時の作業ディレクトリ。相対パスの解決基準に使う */
  cwd?: string;
}

/** PostToolUse hookのstdin JSON構造 */
export interface ToolResultInput {
  tool_name: string;
  /** ツールが返したもの。Bash は stdout・stderr などを持つオブジェクト */
  tool_response?: unknown;
}

/** UserPromptSubmit hookのstdin JSON構造 */
export interface PromptInput {
  prompt: string;
}
