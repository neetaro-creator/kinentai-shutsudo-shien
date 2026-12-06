// PR 本文・Issue コメント・Check Run の内容を作ります。
// AI の要約・Issue タイトル・テストログは信頼できない文字列なので、すべてコードブロックに閉じ込めて表示します。
// （メンション・HTML・画像・リンクが働かないようにするためです）
// 使い方: node render-report.mjs <mode> <out-file>
//   mode: pr | issue-success | issue-failure | check-run
// 入力は環境変数で受け取ります（下の env を参照）。
import fs from 'node:fs';

const [, , mode, outFile] = process.argv;
const env = process.env;
const readIf = (p) => (p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
const readJson = (p) => {
  try {
    return JSON.parse(readIf(p) || 'null');
  } catch {
    return null;
  }
};

// 制御文字を除き、長さを切り詰めます
function clean(text, max) {
  let t = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, '');
  if (t.length > max) t = t.slice(0, max) + '\n…（長いため省略しました）';
  return t;
}
// 中身の ``` で閉じられないよう、中身より長いフェンスで囲みます
function block(text, max = 3000, lang = 'text') {
  const t = clean(text, max) || '（なし）';
  const longest = Math.max(0, ...(t.match(/`+/g) || []).map((s) => s.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${t}\n${fence}`;
}
const tail = (text, lines) => String(text || '').split('\n').slice(-lines).join('\n');

const issue = env.ISSUE_NUMBER;
const runUrl = env.RUN_URL;
const check = readJson(env.CHECK_RESULT) || {};
const test = readJson(env.TEST_RESULT) || {};
const meta = readJson(env.AGENT_META) || {};
const summary = readIf(env.AGENT_SUMMARY);
const testLog = readIf(env.TEST_LOG);
const issueTitle = env.ISSUE_TITLE || '';

const testState =
  test.status === 'passed' ? '✅ 成功' : test.status === 'failed' ? `❌ 失敗（終了コード ${test.exit_code}）` : '⏭ 未実行';
const testTable = [
  '| 項目 | 結果 |',
  '|---|---|',
  `| npm test | ${testState} |`,
  `| 差分検査 | ${check.ok ? '✅ 合格' : check.ok === false ? '❌ 不合格' : '⏭ 未実行'} |`,
  `| 変更ファイル数 | ${check.file_count ?? '-'} |`,
  `| 変更行数 | ${check.changed_lines ?? '-'} |`,
  `| AI の手数 / 拒否された操作 | ${meta.num_turns ?? '-'} / ${meta.permission_denials ?? '-'} |`,
  `| 実行ログ | [Actions の実行](${runUrl}) |`,
].join('\n');

let out = '';
if (mode === 'pr') {
  out = `## AI エージェントによる変更案（Draft）

Issue #${issue} に \`ready\` ラベルが付いたため、Claude Code が作業しました。
**この PR は自動ではマージされません。** 内容を確かめ、必要なら手で直してからマージしてください。

### テスト結果

${testTable}

### 元の Issue のタイトル（そのまま引用）

${block(issueTitle, 300)}

### AI の作業要約（AI が書いた文章です。内容を鵜呑みにしないでください）

${block(summary, 4000)}

### 変更ファイル

${block((check.files || []).join('\n'), 3000)}

### npm test の出力（末尾）

${block(tail(testLog, 60), 6000)}

### 確認のしかた

- このワークフローが \`GITHUB_TOKEN\` で作った PR では、既存の \`test\` ワークフローは**承認待ち**になります。PR 画面の「Approve workflows to run」を押すと、既存のテストも動きます。
- Checks タブの「agent / npm test」が、このワークフローで実行した \`npm test\` の結果です。

Closes #${issue}
`;
} else if (mode === 'issue-success') {
  out = `### AI エージェントの作業が終わりました

Draft PR: ${env.PR_URL}

${testTable}

${test.status === 'failed' ? '⚠️ `npm test` が失敗しています。PR の Checks タブと実行ログで確かめてください。\n' : ''}PR は自動ではマージされません。確認してからマージしてください。もう一度作業させるときは、\`ready\` ラベルを付け直してください。
`;
} else if (mode === 'issue-failure') {
  const stage = env.FAILED_STAGE || '不明';
  // 問題の文にはファイル名（AI が決めた文字列）が入るため、コードブロックで表示します
  const reasons = (check.problems || []).length ? block(check.problems.join('\n'), 3000) : '';
  out = `### AI エージェントの作業を止めました

止まった段階: **${stage}**
PR は作っていません。main にも変更はありません。

${reasons ? `差分検査で見つかった問題:\n\n${reasons}\n\n` : ''}${testTable}

詳しくは[実行ログ](${runUrl})を見てください。Issue を直してから \`ready\` ラベルを付け直すと、もう一度実行します。
`;
} else if (mode === 'check-run') {
  const conclusion = test.status === 'passed' ? 'success' : test.status === 'failed' ? 'failure' : 'neutral';
  out = JSON.stringify({
    name: 'agent / npm test',
    head_sha: env.HEAD_SHA,
    status: 'completed',
    conclusion,
    details_url: runUrl,
    output: {
      title: `npm test: ${testState}`,
      summary: `${testTable}\n`,
      text: `### npm test の出力（末尾）\n\n${block(tail(testLog, 60), 6000)}`,
    },
  });
} else {
  console.error(`unknown mode: ${mode}`);
  process.exit(2);
}
fs.writeFileSync(outFile, out);
