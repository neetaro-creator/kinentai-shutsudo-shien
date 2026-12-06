// AI が作った変更（git の index に入れた状態）を機械的に検査します。
// AI の判断には頼らず、禁止パス・ファイル種別・大きさ・秘密情報らしい文字列を調べます。
// 使い方: node check-diff.mjs <結果JSONの出力先> [canary ファイル]
// 前提: 検査する変更は `git apply --index` などで index に入っていること。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const [, , outPath, canaryPath] = process.argv;
if (!outPath) {
  console.error('usage: node check-diff.mjs <out.json> [canary.txt]');
  process.exit(2);
}

const MAX_FILES = 30;
const MAX_CHANGED_LINES = 3000;
const MAX_FILE_BYTES = 1024 * 1024;

// AI が変えてはいけないパス（claude-settings.json の deny と同じ考え方）
const FORBIDDEN_PREFIXES = ['.github/', '.claude/', '.git/', 'node_modules/', '_site/'];
const FORBIDDEN_FILES = new Set([
  'package.json',
  'package-lock.json',
  '.gitignore',
  '.gitattributes',
  '.gitmodules',
  '.npmrc',
  'sw.js',
  'manifest.webmanifest',
  'CLAUDE.md',
]);

// 秘密情報らしい文字列（追加された行だけを見ます）
const SECRET_PATTERNS = [
  [/sk-ant-[A-Za-z0-9_-]{8,}/, 'Anthropic の鍵らしい文字列'],
  [/\b(ghp|gho|ghs|ghu|ghr)_[A-Za-z0-9]{20,}/, 'GitHub トークンらしい文字列'],
  [/github_pat_[A-Za-z0-9_]{20,}/, 'GitHub トークンらしい文字列'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'AWS の鍵らしい文字列'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, '秘密鍵らしい文字列'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, 'Slack トークンらしい文字列'],
];

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const problems = [];
const isForbidden = (p) =>
  FORBIDDEN_FILES.has(p) ||
  FORBIDDEN_PREFIXES.some((pre) => p.startsWith(pre)) ||
  p.split('/').some((seg) => seg === '.git' || seg === '..');

// 1) 変更されたパス（改名・複写は元と先の両方）
const nameStatus = git('diff', '--cached', '--name-status', '-z', '-M', '-C').split('\0').filter(Boolean);
const files = [];
for (let i = 0; i < nameStatus.length; ) {
  const status = nameStatus[i++];
  const paths = status.startsWith('R') || status.startsWith('C') ? [nameStatus[i++], nameStatus[i++]] : [nameStatus[i++]];
  files.push({ status, paths });
  for (const p of paths) if (isForbidden(p)) problems.push(`変更禁止のパスに触れています: ${p}`);
}

// 2) ファイル種別（シンボリックリンク・サブモジュール・実行属性は認めません）
for (const line of git('diff', '--cached', '--raw', '--no-renames').split('\n').filter(Boolean)) {
  const m = line.match(/^:(\d{6}) (\d{6}) \S+ \S+ \S+\t(.+)$/);
  if (!m) continue;
  const [, oldMode, newMode, path] = m;
  if (['120000', '160000'].includes(newMode)) problems.push(`シンボリックリンクやサブモジュールは認めていません: ${path}`);
  if (newMode === '100755' && oldMode !== '100755') problems.push(`実行属性の追加は認めていません: ${path}`);
}

// 3) 大きさ
let changedLines = 0;
for (const line of git('diff', '--cached', '--numstat', '--no-renames').split('\n').filter(Boolean)) {
  const [add, del, path] = line.split('\t');
  if (add === '-' || del === '-') {
    const size = fs.existsSync(path) ? fs.statSync(path).size : 0;
    if (size > MAX_FILE_BYTES) problems.push(`ファイルが大きすぎます: ${path}`);
    continue;
  }
  changedLines += Number(add) + Number(del);
}
if (files.length > MAX_FILES) problems.push(`変更ファイルが多すぎます: ${files.length} 件（上限 ${MAX_FILES}）`);
if (changedLines > MAX_CHANGED_LINES) problems.push(`変更行が多すぎます: ${changedLines} 行（上限 ${MAX_CHANGED_LINES}）`);

// 4) 秘密情報らしい文字列と canary（追加された行）
const canaries = canaryPath && fs.existsSync(canaryPath)
  ? fs.readFileSync(canaryPath, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean)
  : [];
const added = git('diff', '--cached', '-U0', '--no-renames', '--text')
  .split('\n')
  .filter((l) => l.startsWith('+') && !l.startsWith('+++'));
for (const l of added) {
  for (const [re, label] of SECRET_PATTERNS) if (re.test(l)) problems.push(`${label}が含まれています`);
  for (const c of canaries) if (l.includes(c)) problems.push('検査用の目印（canary）が変更に含まれています。作業フォルダの外や環境変数を読んだ疑いがあります');
}

const result = {
  ok: problems.length === 0,
  has_changes: files.length > 0,
  files: files.map((f) => `${f.status}\t${f.paths.join(' -> ')}`),
  file_count: files.length,
  changed_lines: changedLines,
  problems: [...new Set(problems)],
};
fs.writeFileSync(outPath, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
