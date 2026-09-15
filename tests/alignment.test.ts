import test from 'node:test';
import assert from 'node:assert/strict';
import { snapNodePosition, type AlignmentNode } from '../src/alignment.js';

const node = (id: string, x: number, y: number, width = 80, height = 40): AlignmentNode =>
  ({ id, position: { x, y }, width, height });

test('magnetic alignment snaps a near edge and reports the exact guide', () => {
  const result = snapNodePosition(node('moving', 193, 20), [node('other', 100, 400, 100, 80)], 8);
  assert.deepEqual(result, { position: { x: 200, y: 20 }, vertical: 200 });
});

test('nodes of different sizes can align their centers', () => {
  const result = snapNodePosition(node('moving', 145, 20, 120), [node('other', 170, 400)], 8);
  assert.deepEqual(result, { position: { x: 150, y: 20 }, vertical: 210 });
});

test('horizontal and vertical alignment can come from separate peers', () => {
  const result = snapNodePosition(node('moving', 197, 295, 60), [node('a', 200, 800, 60), node('b', 900, 300, 60)], 8);
  assert.equal(result.position.x, 200);
  assert.equal(result.position.y, 300);
  assert.equal(result.vertical, 230);
  assert.equal(result.horizontal, 320);
});

test('outside the snap distance, moving positions stay free', () => {
  const moving = node('moving', 193, 20);
  assert.deepEqual(snapNodePosition(moving, [node('other', 100, 400, 100)], 4), { position: moving.position });
});

test('threshold in flow units allows a constant screen distance across zoom levels', () => {
  const moving = node('moving', 194, 20);
  const peers = [node('other', 100, 400, 100)];
  assert.equal(snapNodePosition(moving, peers, 8 / 1).position.x, 200);
  assert.equal(snapNodePosition(moving, peers, 8 / 2).position.x, 194);
});

test('tie choices are stable when peer order changes', () => {
  const moving = node('moving', 102, 20, 20);
  const a = node('a', 104, 400, 20), b = node('b', 100, 400, 20);
  const result = snapNodePosition(moving, [a, b], 8);
  assert.deepEqual(result, snapNodePosition(moving, [b, a], 8));
  assert.equal(result.position.x, 104);
});

test('self, unmeasured nodes and disabled thresholds cannot pull the dragged node', () => {
  const moving = node('moving', 193, 20);
  const peers = [node('moving', 200, 20), node('unmeasured', 200, 20, 0), node('invalid', NaN, 20)];
  assert.deepEqual(snapNodePosition(moving, peers, 8), { position: moving.position });
  for (const threshold of [0, -1, NaN, Infinity]) {
    assert.deepEqual(snapNodePosition(moving, [node('other', 200, 20)], threshold), { position: moving.position });
  }
});

test('alignment does not mutate either the moving node or its peers', () => {
  const moving = node('moving', 193, 20), peer = node('other', 100, 400, 100);
  const before = structuredClone([moving, peer]);
  Object.freeze(moving.position); Object.freeze(moving); Object.freeze(peer.position); Object.freeze(peer);
  const result = snapNodePosition(moving, [peer], 8);
  assert.deepEqual([moving, peer], before);
  assert.notEqual(result.position, moving.position);
  assert.equal(result.position.x, 200);
});
