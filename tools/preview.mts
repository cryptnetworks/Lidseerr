// Disposable desktop and phone preview. No existing database or integration config.
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, token } from '../server/database.mts';
import { application } from '../server/server.mts';
import { previewRead } from './preview-catalog.mts';

const db = new DatabaseSync(':memory:');
const code = token();
migrate(db, code);
const origin = 'http://127.0.0.1:5137';
const app = await application(db, origin, {
  base: 'http://127.0.0.1:8686/',
  read: previewRead,
});
const dir = mkdtempSync(join(tmpdir(), 'lidseerr-ui-'));
const file = join(dir, 'setup-code');
process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
writeFileSync(file, code, { mode: 0o600, flag: 'wx' });
await app.listen({ host: '127.0.0.1', port: 5137 });
console.log(
  'Synthetic UI preview',
  origin,
  '• disposable setup code file',
  file,
);
async function stop() {
  await app.close();
  db.close();
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
