import { open, readFile, stat, unlink } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

export async function acquire(filename, waitMs = 0) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    let handle;
    try {
      handle = await open(filename, 'wx');
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let stale = false;
      try {
        const pid = Number((await readFile(filename, 'utf8')).trim());
        if (Number.isSafeInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); } catch (state) { stale = state.code === 'ESRCH'; }
        } else {
          stale = Date.now() - (await stat(filename)).mtimeMs > 5000;
        }
        if (stale) {
          await unlink(filename);
          continue;
        }
      } catch (state) {
        if (state.code === 'ENOENT') continue;
        throw state;
      }
      if (Date.now() >= deadline) throw new Error('LION OS or another maintenance operation is running. Close all LION OS windows and retry.');
      await delay(300);
      continue;
    }
    try {
      await handle.writeFile(String(process.pid));
    } finally {
      await handle.close();
    }
    return async () => {
      if ((await readFile(filename, 'utf8')).trim() === String(process.pid)) await unlink(filename);
    };
  }
}
