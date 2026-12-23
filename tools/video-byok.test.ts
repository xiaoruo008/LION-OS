import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { clientApiDelete, clientApiList, clientApiSave, clientApiSetEnabled } from '../apps/desktop/electron/client-api-config.ts';
import { probeVideoByok, VIDEO_BYOK, videoByokStatus } from '../apps/desktop/electron/video-byok.ts';

test('separate video accounts use DPAPI and read-only origin-bound model discovery', { skip: process.platform !== 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-video-byok-test-'));
  const previous = process.env.LION_APP_DATA;
  process.env.LION_APP_DATA = dir;
  try {
    const profile = VIDEO_BYOK.longxiabot;
    const secret = crypto.randomUUID();
    let calls = 0;
    const transport: typeof fetch = async (url, init) => {
      calls++;
      assert.equal(url, 'https://longxiabot.com/v1/models');
      assert.equal(init?.redirect, 'manual');
      assert.equal(init?.method ?? 'GET', 'GET');
      assert.equal((init?.headers as Record<string,string>).Authorization, 'Bearer ' + secret);
      return Response.json({ data: [{ id: 'seedance-2-0' }, { id: 'a-text-model' }] });
    };
    assert.equal((await probeVideoByok('longxiabot', transport)).status, 'WAITING_FOR_CONFIGURATION');
    assert.equal(calls, 0);
    const saved = clientApiSave('longxiabot', { [profile.credential]: secret });
    assert.equal(saved.status, 'CONFIGURED');
    assert.equal(saved.fields[0]?.value, '');
    assert.equal(process.env[profile.credential], undefined);
    assert.equal(fs.readFileSync(path.join(dir, 'secrets.vault.json'), 'utf8').includes(secret), false);
    assert.equal(clientApiList().find(p => p.id === 'zerofa')?.status, 'WAITING_FOR_CONFIGURATION');
    const connected = await probeVideoByok('longxiabot', transport);
    assert.equal(calls, 1);
    assert.equal(connected.status, 'PASS');
    assert.deepEqual(videoByokStatus('longxiabot')?.videoModels, ['seedance-2-0']);
    const redirect = await probeVideoByok('longxiabot', async () => new Response(null, {
      status: 307, headers: { location: VIDEO_BYOK.zerofa.baseUrl + '/models' },
    }));
    assert.equal(redirect.status, 'FAIL');
    assert.equal((await probeVideoByok('longxiabot', async () => new Response(secret, { status: 403 }))).detail.includes(secret), false);
    clientApiSetEnabled('longxiabot', false);
    assert.equal(videoByokStatus('longxiabot'), undefined);
    assert.equal((await probeVideoByok('longxiabot', transport)).status, 'DISABLED');
    assert.equal(calls, 1);
    clientApiDelete('longxiabot');
    assert.equal(clientApiList().find(p => p.id === 'longxiabot')?.status, 'WAITING_FOR_CONFIGURATION');
  } finally {
    if (previous === undefined) delete process.env.LION_APP_DATA;
    else process.env.LION_APP_DATA = previous;
    if (path.dirname(dir) === os.tmpdir() && path.basename(dir).startsWith('lion-video-byok-test-')) {
      fs.rmSync(dir, { recursive: true });
    }
  }
});
