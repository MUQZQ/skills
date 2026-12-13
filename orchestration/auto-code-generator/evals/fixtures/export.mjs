import { writeFileSync } from 'node:fs';
import { stdin } from 'node:process';
import { text } from 'node:stream/consumers';

const input = await text(stdin);
try {
  const rows = JSON.parse(input);
  if (!Array.isArray(rows) || !rows.every((row) => typeof row === 'string')) {
    throw new SyntaxError();
  }
  writeFileSync(process.argv[2], `${rows.join('\n')}\n`);
} catch (error) {
  if (!(error instanceof SyntaxError)) throw error;
  console.error('输入应为 JSON 字符串数组');
  process.exitCode = 2;
}
