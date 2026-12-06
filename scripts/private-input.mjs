import {execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline';

export async function hiddenJson(prompt) {
  process.stdout.write(prompt + '\n');
  const tty = process.stdin.isTTY;
  if (tty) execFileSync('stty', ['-echo'], {stdio: 'inherit'});
  try {
    const reader = createInterface({input: process.stdin, terminal: false});
    try {for await (const line of reader) {
      try {return JSON.parse(line);} catch {throw Error('Invalid hidden configuration');}
    }}
    finally {reader.close();}
    throw Error('Missing hidden configuration');
  } finally {if (tty) {execFileSync('stty', ['echo'], {stdio: 'inherit'}); process.stdout.write('\n');}}
}
