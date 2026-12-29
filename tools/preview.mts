// Disposable desktop and phone preview. No existing database or integration config.
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../server/database.mts';
import { application } from '../server/server.mts';
import { previewRead } from './preview-catalog.mts';

const db = new DatabaseSync(':memory:');
migrate(db, true);
const origin = 'http://127.0.0.1:5137';
const app = await application(db, origin, {
  base: 'http://127.0.0.1:8686/',
  read: previewRead,
});
await app.listen({ host: '127.0.0.1', port: 5137 });
console.log('Synthetic UI preview', origin);
async function stop() {
  await app.close();
  db.close();
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
