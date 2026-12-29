import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortConsultationList, moveConsultationList, isValidConsultationOrder, isOrderIdArray } from '../lib/consultation-list-order.ts';
const records = [
  { id: 1, isImportant: true, title: 'A', estimateId: 11 },
  { id: 2, title: 'B', estimateId: 22 },
  { id: 3, isImportant: true, title: 'C', estimateId: 33 },
  { id: 4, title: 'D', estimateId: 44 },
  { id: 5, title: 'E', estimateId: 55 },
];
const ids = xs => xs.map(x => x.id);
test('legacy view still pins and orders newest first', () => assert.deepEqual(ids(sortConsultationList(records)), [3,1,5,4,2]));
test('arrow moves and rank save/reopen preserve record metadata', () => {
  const order = moveConsultationList(records, ids(records), 1, 3);
  assert.deepEqual(order, [1,3,5,4,2]);
  const saved = JSON.parse(JSON.stringify(records.map(item => ({...item, listOrder: order.indexOf(item.id)+1}))));
  assert.deepEqual(ids(sortConsultationList(saved)), order);
  assert.deepEqual(saved.map(({listOrder,...item})=>item), records);
});
test('drag inserts rather than exchanging endpoints', () => {
  assert.deepEqual(moveConsultationList(records, ids(records), 2, 5), [3,1,2,5,4]);
  assert.deepEqual(moveConsultationList(records, ids(records), 5, 2), [3,1,4,2,5]);
});
test('filtered-out row stays in its slot', () => assert.deepEqual(moveConsultationList(records, [5,2], 2, 5), [3,1,2,4,5]));
test('cross-pin, unknown, filtered-out and no-op moves rejected', () => {
  for (const [visible, a,b] of [[ids(records),1,2],[ids(records),6,2],[[5],5,2],[ids(records),2,2]]) {
    assert.equal(moveConsultationList(records,visible,a,b),null);
  }
});
test('invalid or foreign IDs and duplicates rejected', () => {
  for (const order of [[3,1,5,4], [3,1,5,4,6], [3,1,5,5,2], [5,3,1,4,2]]) {
    assert.equal(isValidConsultationOrder(records,order),false);
  }
  assert.equal(isValidConsultationOrder(records,[1,3,2,5,4]),true);
  for (const invalid of [null,[],[0],[-1],[1.1],['1'],[1,1]]) assert.equal(isOrderIdArray(invalid),false);
});
test('new items and importance changes keep pinned groups', () => {
  const saved = records.map((item, index)=>({...item,listOrder:index+1}));
  assert.deepEqual(ids(sortConsultationList([...saved,{id:6}])),[1,3,6,2,4,5]);
  assert.deepEqual(ids(sortConsultationList(saved.map(item=>item.id===4?{...item,isImportant:true}:item))),[1,3,4,2,5]);
});
