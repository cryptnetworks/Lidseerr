import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

export async function hiddenPassword() {
  if (!process.stdin.isTTY || !process.stderr.isTTY)
    throw Error('Local terminal required.');
  // readline controls terminal raw mode. Discard every echoed character.
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const reader = createInterface({
    input: process.stdin,
    output: silent,
    terminal: true,
    historySize: 0,
  });
  const abort = new AbortController();
  reader.once('SIGINT', () => abort.abort());
  reader.once('close', () => abort.abort());
  try {
    process.stderr.write('New administrator password (15–256 characters): ');
    const first = await reader.question('', { signal: abort.signal });
    process.stderr.write('\nConfirm password: ');
    const second = await reader.question('', { signal: abort.signal });
    if (first !== second) throw Error('Passwords did not match.');
    return first;
  } finally {
    reader.close();
    process.stderr.write('\n');
  }
}
