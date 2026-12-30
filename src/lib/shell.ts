/**
 * Bash のコマンド文字列を、部分（1つのコマンド）ごとの語の並びにする
 *
 * hook はコマンド名と引数で判定する。引数の中の文（コミットメッセージや検索語）や heredoc の本文を
 * コマンドと取り違えないよう、クォート・heredoc・コメント・リダイレクトを読んでから区切る。
 * `$( )` とバッククォートの中、シェルに渡すスクリプト（`sh -c '…'`、`bash <<EOF`）は、コマンドとして読む。
 *
 * シェルの文法をすべては追わない（変数の展開はしない）。読み切れなかったとき（クォートや heredoc が
 * 閉じない等）は、クォートを読まずに区切った部分も足して、判定を厳しい側に倒す。
 *
 * ここは純粋関数のみ。
 */

/** コマンドの1部分（; & | ( ) と改行で区切ったもの） */
export interface Segment {
  /** 語の並び。クォートは外し、リダイレクトは除く。先頭に sudo や FOO=1 が付くことがある */
  words: string[];
  /** | でつながった左側の部分の語。つながっていなければ null */
  from: string[] | null;
  /** `$( )`・バッククォート・シェルに渡すスクリプト・`find -exec` のコマンドの入れ子の深さ。一番外が 0 */
  depth: number;
}

export interface Parsed {
  /** 見つけた順の部分。`$( )` の中の部分は、それを含む部分より前に並ぶ */
  segments: Segment[];
  /** 読み切れなかった */
  open: boolean;
}

/** heredoc の本文と、それを受け取る部分の語 */
interface Heredoc {
  owner: string[];
  body: string;
  depth: number;
}

/** 本文をまだ読んでいない heredoc */
interface Pending {
  delim: string;
  /** `<<-` の形（行頭のタブを除いて区切りと比べる） */
  tabs: boolean;
  owner: string[];
}

/** 入れ子の深さの上限。超えたら読み切れなかったものとして扱う */
const MAX_DEPTH = 32;

/** `$( )` やバッククォートを読んだ跡として語に残す目印（中身はコマンドとして別に読む） */
const SUBSTITUTION = "$()";

/** クォートの外で、特別な意味を持たない文字の並び */
const PLAIN = /[^ \t\r\n\\'"$`#<>;&|()]+/y;
/** ダブルクォートの中で、特別な意味を持たない文字の並び */
const PLAIN_IN_QUOTES = /[^"\\$`]+/y;

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

/** パスを除いた名前（/bin/rm → rm） */
function baseName(word: string): string {
  return word.slice(word.lastIndexOf("/") + 1);
}

/** シェルの名前か（/bin/bash も） */
export function isShell(word: string | undefined): boolean {
  return word !== undefined && SHELLS.has(baseName(word));
}

function scan(src: string, baseDepth: number): { segments: Segment[]; heredocs: Heredoc[]; open: boolean } {
  const segments: Segment[] = [];
  const heredocs: Heredoc[] = [];
  let open = false;
  let i = 0;

  /** 特別な意味を持たない文字の並びを読む（無ければ空） */
  function plain(pattern: RegExp): string {
    pattern.lastIndex = i;
    const text = pattern.exec(src)?.[0] ?? "";
    i += text.length;
    return text;
  }

  /** 待っている heredoc の本文を、区切りの行まで読む */
  function readHeredocs(pending: Pending[], depth: number): void {
    for (const h of pending.splice(0)) {
      const start = i;
      let end = -1;
      while (end === -1 && i < src.length) {
        const lineStart = i;
        const newline = src.indexOf("\n", i);
        const lineEnd = newline === -1 ? src.length : newline;
        i = Math.min(lineEnd + 1, src.length);
        const line = src.slice(lineStart, lineEnd);
        if ((h.tabs ? line.replace(/^\t+/, "") : line) === h.delim) end = lineStart;
      }
      if (end === -1) open = true;
      heredocs.push({ owner: h.owner, body: src.slice(start, end === -1 ? src.length : end), depth });
    }
  }

  /** `<<` の後ろの区切りの語を読む（`<<` は読んだ後）。区切りが無ければ null */
  function heredocStart(owner: string[]): Pending | null {
    const tabs = src[i] === "-";
    if (tabs) i++;
    while (src[i] === " " || src[i] === "\t") i++;
    let delim = "";
    while (i < src.length && !" \t\r\n;&|()<>".includes(src[i])) {
      const ch = src[i];
      if (ch === "'" || ch === '"') {
        const end = src.indexOf(ch, i + 1);
        if (end === -1) return null; // 閉じないクォートは、呼び出し元が読み切れなかったものとして扱う
        delim += src.slice(i + 1, end);
        i = end + 1;
      } else if (ch === "\\") {
        delim += src[i + 1] ?? "";
        i += 2;
      } else {
        delim += ch;
        i++;
      }
    }
    return delim ? { delim, tabs, owner } : null;
  }

  /** `$'…'` の中身を、閉じるクォートまで読む（`$'` は読んだ後） */
  function ansiQuoted(): string {
    let text = "";
    while (i < src.length && src[i] !== "'") {
      if (src[i] === "\\") i++;
      text += src[i] ?? "";
      i++;
    }
    if (i >= src.length) open = true;
    i++;
    return text;
  }

  /** ダブルクォートの中身を、閉じるクォートまで読む（開くクォートは読んだ後） */
  function doubleQuoted(depth: number): string {
    let text = "";
    while (i < src.length) {
      text += plain(PLAIN_IN_QUOTES);
      const ch = src[i];
      if (ch === '"') {
        i++;
        return text;
      }
      if (ch === "\\") {
        // \ が意味を持つのは " \ $ ` と改行の前だけ。それ以外は \ も文字として残る
        const next = src[i + 1] ?? "";
        if (next !== "\n") text += '"\\$`'.includes(next) ? next : `\\${next}`;
        i += 2;
      } else if (ch === "$" && src[i + 1] === "(") {
        i += 2;
        commands(")", depth + 1);
        text += SUBSTITUTION;
      } else if (ch === "`") {
        i++;
        commands("`", depth + 1);
        text += SUBSTITUTION;
      } else if (ch !== undefined) {
        text += ch;
        i++;
      }
    }
    open = true;
    return text;
  }

  /** closer（`)` かバッククォート。一番外では空）が来るか末尾まで、コマンドの並びを読む */
  function commands(closer: ")" | "`" | "", depth: number): void {
    if (depth > MAX_DEPTH) {
      open = true;
      i = src.length;
      return;
    }
    let words: string[] = [];
    let word = null as string | null;
    let from = null as string[] | null;
    /** 次の語はリダイレクト先なので、引数に入れない */
    let skipWord = false;
    let parens = 0;
    const pending: Pending[] = [];

    const add = (text: string): void => {
      word = (word ?? "") + text;
    };
    const endWord = (): void => {
      if (word === null) return;
      if (!skipWord) words.push(word);
      skipWord = false;
      word = null;
    };
    const endSegment = (piped = false): void => {
      endWord();
      skipWord = false;
      if (words.length > 0) segments.push({ words, from, depth });
      from = piped ? words : null;
      words = [];
    };

    while (i < src.length) {
      const text = plain(PLAIN);
      if (text) add(text);
      const ch = src[i];
      if (ch === undefined) break;
      if (ch === closer && (ch !== ")" || parens === 0)) {
        i++;
        endSegment();
        return;
      }
      if (ch === "\\") {
        // 行末の \ は行の継続。それ以外は、次の文字をそのまま語に入れる
        if (src[i + 1] !== "\n") add(src[i + 1] ?? "");
        i += 2;
      } else if (ch === "'") {
        const end = src.indexOf("'", i + 1);
        if (end === -1) open = true;
        add(src.slice(i + 1, end === -1 ? src.length : end));
        i = end === -1 ? src.length : end + 1;
      } else if (ch === '"') {
        i++;
        add(doubleQuoted(depth));
      } else if (ch === "$" && src[i + 1] === "'") {
        i += 2;
        add(ansiQuoted());
      } else if (ch === "$" && src[i + 1] === "(") {
        i += 2;
        commands(")", depth + 1);
        add(SUBSTITUTION);
      } else if (ch === "`") {
        i++;
        commands("`", depth + 1);
        add(SUBSTITUTION);
      } else if (ch === "#" && word === null) {
        // 語の先頭の # から行末まではコメント
        const newline = src.indexOf("\n", i);
        i = newline === -1 ? src.length : newline;
      } else if (ch === " " || ch === "\t" || ch === "\r") {
        endWord();
        i++;
      } else if (ch === "\n") {
        i++;
        // 空の行は | のつながりを切らない（curl … | の次の行に sh）
        if (words.length > 0 || word !== null) endSegment();
        readHeredocs(pending, depth);
      } else if (ch === "<" && src[i + 1] === "<" && src[i + 2] !== "<") {
        endWord();
        i += 2;
        const heredoc = heredocStart(words);
        if (heredoc) pending.push(heredoc);
      } else if (ch === "<" || ch === ">" || (ch === "&" && src[i + 1] === ">")) {
        // リダイレクト。fd の数字（2> の 2）とリダイレクト先（<<< の文字列も）は、引数に入れない
        if (word !== null && /^\d+$/.test(word)) word = null;
        endWord();
        i++;
        while ("<>&|".includes(src[i] ?? "\n")) i++;
        skipWord = true;
      } else if (ch === ";" || ch === "&") {
        endSegment();
        i++;
      } else if (ch === "|") {
        const or = src[i + 1] === "|";
        endSegment(!or);
        i += or || src[i + 1] === "&" ? 2 : 1;
      } else if (ch === "(" || ch === ")") {
        endSegment();
        parens = Math.max(0, parens + (ch === "(" ? 1 : -1));
        i++;
      } else {
        add(ch);
        i++;
      }
    }
    endSegment();
    if (closer) open = true;
  }

  commands("", baseDepth);
  return { segments, heredocs, open };
}

/** クォートを読まずに ; & | と改行で区切る。読み切れなかったコマンドを、厳しい側で判定するために使う */
function splitLoosely(command: string): string[][] {
  return command
    .replace(/\\\n/g, " ")
    .split(/[;&|\n]+/)
    .map((part) =>
      part
        .trim()
        .split(/\s+/)
        .map((w) => w.replace(/['"]/g, ""))
        .filter(Boolean),
    )
    .filter((words) => words.length > 0);
}

/**
 * コマンドを部分に分ける
 *
 * シェルに渡すスクリプト（`sh -c '…'` の文字列と、シェルが受け取る heredoc の本文）は、その中の部分も足す。
 * シェルかどうかは、部分の語にシェルの名前があるかで見る（`sudo bash -c`・`docker exec app sh -c` も当たる）。
 * `find … -exec コマンド ;` のコマンドも、部分として足す。
 * 読み切れなかったときは、クォートを読まずに区切った部分も足す。
 */
export function parseCommand(command: string, depth = 0): Parsed {
  const { segments, heredocs, open } = scan(command, depth);
  let unread = open;

  const scripts: Array<{ text: string; depth: number }> = [];
  for (const seg of segments) {
    const shell = seg.words.findIndex((w) => isShell(w));
    if (shell === -1) continue;
    const flag = seg.words.findIndex((w, k) => k > shell && /^-[a-zA-Z]*c$/.test(w));
    const text = flag === -1 ? undefined : seg.words[flag + 1];
    if (text !== undefined) scripts.push({ text, depth: seg.depth + 1 });
  }
  for (const h of heredocs) {
    if (h.owner.some((w) => isShell(w))) scripts.push({ text: h.body, depth: h.depth + 1 });
  }
  const executed: Segment[] = [];
  for (const seg of segments) {
    if (commandWords(seg.words)[0] !== "find") continue;
    for (const words of findExecCommands(seg.words)) {
      executed.push({ words, from: null, depth: seg.depth + 1 });
    }
  }
  for (const script of scripts) {
    const inner = parseCommand(script.text, script.depth);
    for (const seg of inner.segments) segments.push(seg);
    unread ||= inner.open;
  }
  for (const seg of executed) segments.push(seg);

  if (unread && depth === 0) {
    for (const words of splitLoosely(command)) segments.push({ words, from: null, depth: 0 });
  }
  return { segments, open: unread };
}

/** シェルの予約語のうち、後ろにコマンドが続くもの（then rm … / do rm … / { rm …; }） */
const KEYWORDS = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{"]);

/** コマンド名の前に付く前置き（別のコマンドを実行するコマンド） */
interface Prefix {
  /** オプションのうち、次の語を値に取るもの（sudo -u root の -u） */
  valued: Set<string>;
  /** コマンドの前に置く、オプションでない語の数（timeout 5 の 5） */
  operands: number;
}

const prefix = (valued = "", operands = 0): Prefix => ({
  valued: new Set(valued.split(" ").filter(Boolean)),
  operands,
});

const PREFIXES = new Map<string, Prefix>([
  ["sudo", prefix("-u --user -g --group -h --host -p --prompt -C -D -R -T")],
  ["env", prefix("-u --unset -C --chdir -P")],
  ["time", prefix("-o --output -f --format")],
  ["nohup", prefix()],
  ["command", prefix()],
  ["builtin", prefix()],
  ["exec", prefix("-a")],
  ["nice", prefix("-n --adjustment")],
  ["timeout", prefix("-s --signal -k --kill-after", 1)],
  ["xargs", prefix("-I -J -n -L -P -s -S -R -d -a -E --max-args --max-procs")],
]);

/**
 * 前置き（予約語 / sudo・xargs などとそのオプション / 環境変数の代入）を読み飛ばし、
 * コマンド名をパスを除いた名前にした語の並び
 *
 * コマンドが無い部分（代入だけ等）は空になる。
 */
export function commandWords(words: string[]): string[] {
  let i = 0;
  while (i < words.length) {
    const word = words[i];
    const wrapper = PREFIXES.get(baseName(word));
    if (KEYWORDS.has(word) || /^\w+=/.test(word)) {
      i++;
    } else if (word === "function") {
      i += 2; // function 名前 { … }
    } else if (wrapper) {
      i++;
      while (i < words.length && words[i].startsWith("-")) i += wrapper.valued.has(words[i]) ? 2 : 1;
      i += wrapper.operands;
    } else {
      break;
    }
  }
  const rest = words.slice(i);
  if (rest.length > 0) rest[0] = baseName(rest[0]);
  return rest;
}

/** find が、見つけたものごとに実行するコマンドを取るオプション */
const FIND_EXEC = new Set(["-exec", "-execdir", "-ok", "-okdir"]);

/** `find … -exec コマンド ;` のコマンドの語。-exec が複数あれば、すべて返す */
function findExecCommands(words: string[]): string[][] {
  const found: string[][] = [];
  for (let i = 0; i < words.length; i++) {
    if (!FIND_EXEC.has(words[i])) continue;
    let end = i + 1;
    while (end < words.length && words[end] !== ";" && words[end] !== "+") end++;
    if (end > i + 1) found.push(words.slice(i + 1, end));
    i = end;
  }
  return found;
}

/** git のグローバルオプションのうち、次の語を値に取るもの */
const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);

/** git のサブコマンドとその後ろの語。`-C dir` があれば、その作業ディレクトリも返す */
export function gitSubcommand(args: string[]): { sub: string; rest: string[]; dir?: string } | null {
  let dir: string | undefined;
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) {
    if (args[i] === "-C") dir = args[i + 1];
    i += GIT_OPTIONS_WITH_VALUE.has(args[i]) ? 2 : 1;
  }
  return i < args.length ? { sub: args[i], rest: args.slice(i + 1), dir } : null;
}

/**
 * オプションを読み飛ばした、次のサブコマンドの候補と、その後ろの語
 *
 * gh のように、オプションが値を取るかどうかがサブコマンドごとに違うコマンドに使う。`--name=値` と `-abc` は
 * 1語で終わる。`-x` と `--name` は、次の語を値として取る場合と取らない場合があるので、どちらの読み方の
 * サブコマンドも返す（`-R o/r delete v1` なら `o/r` と `delete`）。`--` の後ろは見ない。
 */
export function subcommandCandidates(args: string[]): { sub: string; rest: string[] }[] {
  const found: { sub: string; rest: string[] }[] = [];
  let mayBeValue = false;
  for (const [i, a] of args.entries()) {
    if (a === "--") break;
    if (a.startsWith("-")) {
      mayBeValue = !a.includes("=") && (a.startsWith("--") || a.length === 2);
      continue;
    }
    found.push({ sub: a, rest: args.slice(i + 1) });
    if (!mayBeValue) break;
    mayBeValue = false;
  }
  return found;
}

/** コマンドの中の、git のサブコマンドの呼び出し */
export interface GitCall {
  /** サブコマンドの後ろの語 */
  rest: string[];
  /** `-C dir` で指定された作業ディレクトリ */
  dir?: string;
  /** 同じ呼び出しの中で、これより前に他のコマンドがある */
  chained: boolean;
}

/**
 * コマンドの中の `git <sub>` を、出てくる順にすべて返す
 *
 * コマンドを部分に分け、前置きと git のグローバルオプション（-C dir / -c k=v 等）を読み飛ばした最初の語が
 * sub なら当たり。
 *
 * 「前にある」のは、同じ深さか外側の部分だけ。`git push origin "$(git branch --show-current)"` の `$( )` の中は
 * 引数を作るだけなので、前にあるコマンドには数えない。
 */
export function findGitCalls(command: string, sub: string): GitCall[] {
  const { segments } = parseCommand(command);
  const calls: GitCall[] = [];
  for (const [k, seg] of segments.entries()) {
    const [name, ...args] = commandWords(seg.words);
    if (name !== "git") continue;
    const git = gitSubcommand(args);
    if (git?.sub !== sub) continue;
    const chained = segments.slice(0, k).some((s) => s.depth <= seg.depth);
    calls.push({ rest: git.rest, dir: git.dir, chained });
  }
  return calls;
}
