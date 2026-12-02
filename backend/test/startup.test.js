import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('API initialization does not require writable upload or backup directories', () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/server.js');"], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      // These paths have a regular file as their parent and cannot be created.
      UPLOAD_DIR: fileURLToPath(new URL('./startup.test.js/uploads', import.meta.url)),
      LOCAL_BACKUP_DIR: fileURLToPath(new URL('./startup.test.js/backups', import.meta.url)),
    },
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
});
