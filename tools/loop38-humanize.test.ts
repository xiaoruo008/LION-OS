/** LOOP38 测试：人话转接层 —— 技术文本绝不裸奔到客户眼前。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { humanizeRules, humanizeError, humanizeSource, humanize } from '../apps/desktop/electron/humanize-service.ts';

test('模型代号与状态枚举被翻成人话', () => {
  const raw = '本地模型「BAAI bge-m3 GGUF」属于 F_EMBEDDING 类，下载=DOWNLOADED，校验=SHA256_VERIFIED，推理测试=PENDING，商业许可=PERMITTED。';
  const r = humanizeRules(raw);
  assert.ok(!/BAAI|GGUF|F_EMBEDDING|DOWNLOADED|SHA256|PENDING|PERMITTED/.test(r.text), '裸技术术语应被清除');
  assert.ok(/商品知识检索工具/.test(r.text), '模型代号应翻成人话标签');
  assert.ok(/已下载/.test(r.text), '状态应翻成人话');
  assert.equal(r.changed, true);
});

test('stderr 堆栈与 kb-id 被清除', () => {
  const raw = 'llm status=FAIL stderr=m_params: setting dry_penalty_last_n to ctx_size = 1024 common_init: n_threads=4 CUDA: ARCHS=500,610,700,750,800。来源：kb-model-bge-m3-embedding-gguf、kb-model-qwen2.5-3b。';
  const r = humanizeRules(raw);
  assert.ok(!/stderr|m_params|dry_penalty|CUDA|n_threads|kb-model-/.test(r.text), '堆栈与 id 应被清除');
  assert.ok(r.text.length > 0);
});

test('错误转人话：401 / 403 / 超时 / 模型失败各有对应说法', () => {
  assert.ok(/密钥|设置/.test(humanizeError('INVALID HTTP 401 unauthorized token')));
  assert.ok(/余额/.test(humanizeError('403 Insufficient Balance')));
  assert.ok(/网络|慢|超时/.test(humanizeError('TIMEOUT network unreachable')));
  assert.ok(/本地模型|已有资料/.test(humanizeError('llm status=FAIL stderr=warmup')));
  assert.ok(humanizeError(null).length > 0);
});

test('来源标签人话化，不暴露 kb-id', () => {
  assert.equal(humanizeSource('model', 'N/A'), '工具说明');
  assert.equal(humanizeSource('page', '工作台'), '页面说明 · 工作台');
});

test('LLM 润色失败时规则层兜底，且不接受答非所问', async () => {
  const raw = 'BAAI bge-m3 GGUF 已下载 DOWNLOADED';
  const a = await humanize({}, raw, { polish: true });
  assert.equal(a.polished, false, '无 polish 函数时不调用模型');
  assert.ok(!/BAAI|GGUF|DOWNLOADED/.test(a.text));

  const b = await humanize({ polish: async () => '1875' }, raw, { polish: true });
  assert.equal(b.polished, false, '模型答非所问（纯数字）应被拒绝');

  const c = await humanize({ polish: async () => '商品知识检索工具已经下载好了' }, raw, { polish: true });
  assert.equal(c.polished, true, '合格的润色应被采用');
  assert.ok(!/BAAI|GGUF/.test(c.text));
});
