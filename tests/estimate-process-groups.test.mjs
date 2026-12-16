import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateProcessKey, estimateProcessName, estimateProcessOrder, estimateProcessPayload, groupEstimateProcesses } from '../lib/estimate-process-groups.ts';

const existing = { processGroup: '추가견적', category: '가스 철거', amount: 220000 };
const fresh = { processGroupId: 'process:new', processGroup: '', category: '도배', amount: 450000 };

test('legacy ordering and unnamed placeholders remain readable', () => {
  const items = [{processGroup:'목공'}, existing, {processGroup:'\u200B169'}];
  assert.deepEqual(groupEstimateProcesses(items, estimateProcessOrder(items, ['추가견적', '목공'])).map(g => g.name),
    ['추가견적', '목공', '']);
});

test('typing a duplicate name never moves an item into the existing section', () => {
  const order = [estimateProcessKey(existing), estimateProcessKey(fresh)];
  for (const name of ['', 'ㅊ', '추가', '추가견', '추가견적']) {
    const groups = groupEstimateProcesses([existing, {...fresh, processGroup: name}], order);
    assert.deepEqual(groups.map(g=>g.indices), [[0], [1]]);
    assert.equal(groups[1].key, estimateProcessKey(fresh));
  }
});

test('save, reopen, ordering, and legacy downstream labels retain duplicate sections', () => {
  const items = [existing, {...fresh, processGroup: existing.processGroup}];
  const order = [estimateProcessKey(items[1]), estimateProcessKey(items[0])];
  const payload = estimateProcessPayload(items, order);
  assert.deepEqual(payload.processOrder, ['추가견적']);
  const saved = JSON.parse(JSON.stringify(payload.items.map(it => ({
    ...it, processGroup: estimateProcessName(it), processGroupId: estimateProcessKey(it),
  }))));
  const groups = groupEstimateProcesses(saved, estimateProcessOrder(saved, payload.processOrder));
  assert.deepEqual(groups.map(g=>g.key), order);
  assert.deepEqual(groups.map(g=>g.name), ['추가견적', '추가견적']);
  assert.deepEqual(saved.map(it=>it.amount), [450000, 220000]);
});
