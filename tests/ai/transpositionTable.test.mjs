// jshint esversion: 6

import {addTest, assert} from '../../tests/test_framework.mjs';
import {MoveType, Side} from '../../core/power.common.mjs';
import {
  TranspositionTable,
  TranspositionTable3Way,
  TT_BOUND,
  NO_PACKED_MOVE,
  MOVE_TYPE_CODE,
  decodeAction,
  packAction,
  unpackAction
} from '../../ai/transpositionTable.mjs';

const ALL_VALID_MOVE_TYPES = [
  MoveType.MOVE,
  MoveType.CASTLE,
  MoveType.ATTACK,
  MoveType.EN_PASSANT_ATTACK,
  MoveType.PROMOTION,
  MoveType.PROMOTION_ATTACK,
  MoveType.SACRIFICE
];

addTest('TranspositionTable: default fixed memory size is 1.25 MiB', () => {
  const tt = new TranspositionTable();
  assert.equals(tt.bucketCount, 32768);
  assert.equals(tt.slotCount, 65536);
  // 65536 * (4 + 4 + 8 + 4) = 1310720 bytes = 1.25 MiB
  assert.equals(tt.byteLength, 1310720);
  assert.equals(tt.size(), 0);
  assert.equals(tt.generation, 0);

  assert.throws(() => new TranspositionTable(0));
  assert.throws(() => new TranspositionTable(30));
  assert.throws(() => new TranspositionTable(-8));
});

addTest('TranspositionTable: round-trips all 7 MoveTypes and boundary coords', () => {
  const tt = new TranspositionTable(16);
  const out = { score: 0, depth: 0, action: null };

  ALL_VALID_MOVE_TYPES.forEach((type, idx) => {
    const h1 = 0x80000000 + idx * 17;
    const h2 = 0xF0000001 + idx * 31;
    const src = idx % 2 === 0 ? [0, 0] : [4, 7];
    const dst = idx % 2 === 0 ? [4, 7] : [2, 3];
    const action = { src, dst, type };
    const stored = tt.store(h1, h2, Side.WHITE, idx + 0.25, action, idx);
    assert.equals(stored, true);

    assert.equals(tt.probe(h1, h2, Side.WHITE, idx, out), true);
    assert.equals(out.score, idx + 0.25);
    assert.equals(out.depth, idx);
    assert.deepEquals(out.action, action);
  });
});

addTest('TranspositionTable: round-trips action === null and Float64 scores', () => {
  const tt = new TranspositionTable(8);
  const out = { score: 0, depth: 0, action: null };
  const scores = [-12.345678901234567, 0.1 + 0.2, -999.875, 0, -0];

  scores.forEach((score, i) => {
    const h1 = 100 + i;
    const h2 = 200 + i * 7;
    assert.equals(tt.store(h1, h2, Side.BLACK, score, null, 2), true);
    assert.equals(tt.probe(h1, h2, Side.BLACK, 2, out), true);
    assert.areSame(out.score, score);
    assert.isNull(out.action);
    assert.equals(out.depth, 2);
  });
});

addTest('TranspositionTable: separates WHITE and BLACK for same key', () => {
  const tt = new TranspositionTable(8);
  const out = { score: 0, depth: 0, action: null };
  const wAction = { src: [0, 6], dst: [0, 5], type: MoveType.MOVE };
  const bAction = { src: [4, 1], dst: [4, 2], type: MoveType.MOVE };

  assert.equals(tt.store(0x1234, 0x5678, Side.WHITE, 1.5, wAction, 1), true);
  assert.equals(tt.store(0x1234, 0x5678, Side.BLACK, -2.5, bAction, 2), true);

  assert.equals(tt.size(), 2);
  assert.equals(tt.size(Side.WHITE), 1);
  assert.equals(tt.size(Side.BLACK), 1);

  assert.equals(tt.probe(0x1234, 0x5678, Side.WHITE, 1, out), true);
  assert.equals(out.score, 1.5);
  assert.deepEquals(out.action, wAction);

  assert.equals(tt.probe(0x1234, 0x5678, Side.BLACK, 2, out), true);
  assert.equals(out.score, -2.5);
  assert.deepEquals(out.action, bAction);
});

addTest('TranspositionTable: rejects 64-bit collisions in the same bucket', () => {
  const tt = new TranspositionTable(8);
  const out = { score: 0, depth: 0, action: null };
  const h1 = 0x11111111;
  const h2 = 0x22222222;
  // Flipping the same bits in h1 and h2 leaves (h1 ^ h2) identical -> same bucket.
  const colHi = h1 ^ 0x00000005;
  const colLo = h2 ^ 0x00000005;

  assert.equals(tt.store(h1, h2, Side.WHITE, 3.0, { src: [1, 1], dst: [1, 2], type: MoveType.MOVE }, 1), true);
  assert.equals(tt.probe(colHi, colLo, Side.WHITE, 10, out), false);
  assert.isNull(tt.get(colHi, colLo, Side.WHITE));
  assert.equals(tt.hits, 0);

  // Also test single-word difference sharing the same bucket via upper bits.
  assert.equals(tt.probe(h1 ^ 0x100, h2 ^ 0x100, Side.WHITE, 10, out), false);
  assert.equals(tt.probe(h1, h2, Side.WHITE, 10, out), true);
  assert.equals(tt.hits, 1);
});

addTest('TranspositionTable: enforces slotDepth <= queryDepth', () => {
  const tt = new TranspositionTable(8);
  const out = { score: 0, depth: 0, action: null };
  tt.store(10, 20, Side.WHITE, 4.25, null, 2);

  assert.equals(tt.probe(10, 20, Side.WHITE, 1, out), false);
  assert.equals(tt.probe(10, 20, Side.WHITE, 2, out), true);
  assert.equals(out.score, 4.25);
  assert.equals(tt.probe(10, 20, Side.WHITE, 5, out), true);
  assert.equals(tt.get(10, 20, Side.WHITE).depth, 2);
});

addTest('TranspositionTable: 2-way depth-preferred + generation-aging replacement', () => {
  const tt = new TranspositionTable(8);
  // All three keys have (h1 ^ h2) === 0 -> bucket 0.
  const k1 = [0x0100, 0x0100];
  const k2 = [0x0200, 0x0200];
  const k3 = [0x0300, 0x0300];
  const k4 = [0x0400, 0x0400];

  // Fill slot 0 (k1, depth 1) and slot 1 (k2, depth 3).
  tt.store(k1[0], k1[1], Side.WHITE, 10, null, 1);
  tt.store(k2[0], k2[1], Side.WHITE, 20, null, 3);
  assert.notNull(tt.get(k1[0], k1[1], Side.WHITE));
  assert.notNull(tt.get(k2[0], k2[1], Side.WHITE));

  // Shallower k3 (depth 2 > k1's 1) preserves deeper slot 0 (k1) and replaces slot 1 (k2).
  tt.store(k3[0], k3[1], Side.WHITE, 30, null, 2);
  assert.notNull(tt.get(k1[0], k1[1], Side.WHITE));
  assert.isNull(tt.get(k2[0], k2[1], Side.WHITE));
  assert.notNull(tt.get(k3[0], k3[1], Side.WHITE));

  // Deeper k4 (depth 0 <= k1's 1) takes slot 0 and demotes k1 to slot 1 (replacing k3).
  tt.store(k4[0], k4[1], Side.WHITE, 40, null, 0);
  assert.notNull(tt.get(k4[0], k4[1], Side.WHITE));
  assert.notNull(tt.get(k1[0], k1[1], Side.WHITE));
  assert.isNull(tt.get(k3[0], k3[1], Side.WHITE));

  // Same key in same generation ignores shallower update, accepts deeper update.
  assert.equals(tt.store(k4[0], k4[1], Side.WHITE, 99, null, 3), false);
  assert.equals(tt.get(k4[0], k4[1], Side.WHITE).score, 40);
  assert.equals(tt.store(k4[0], k4[1], Side.WHITE, 41, null, 0), true);
  assert.equals(tt.get(k4[0], k4[1], Side.WHITE).score, 41);

  // Advance generation: stale slot 0 (k4) replaced by k2, demoting stale k4 over stale k1.
  tt.nextGeneration();
  assert.equals(tt.generation, 1);
  tt.store(k2[0], k2[1], Side.WHITE, 50, null, 5);
  assert.notNull(tt.get(k2[0], k2[1], Side.WHITE));
  assert.notNull(tt.get(k4[0], k4[1], Side.WHITE));
  assert.isNull(tt.get(k1[0], k1[1], Side.WHITE));

  // Stale slot 0 + live current-gen slot 1 must not demote stale slot 0 over slot 1.
  const tt2 = new TranspositionTable(8);
  tt2.store(k1[0], k1[1], Side.WHITE, 1, null, 1); // slot 0, gen 0
  tt2.nextGeneration(); // gen 1
  tt2.store(k1[0], k1[1], Side.WHITE, 2, null, 1); // refreshes slot 0 to gen 1
  tt2.store(k2[0], k2[1], Side.WHITE, 3, null, 2); // slot 1, gen 1
  // Refresh slot 1 to gen 2 while slot 0 remains gen 1.
  tt2.nextGeneration(); // gen 2
  tt2.store(k2[0], k2[1], Side.WHITE, 4, null, 2); // updates slot 1 in place at gen 2
  tt2.store(k3[0], k3[1], Side.WHITE, 5, null, 4); // slot 0 stale, slot 1 live & deeper -> promote k2 to slot 0, k3 to slot 1!
  assert.notNull(tt2.get(k3[0], k3[1], Side.WHITE));
  assert.notNull(tt2.get(k2[0], k2[1], Side.WHITE));
  assert.equals(tt2.get(k2[0], k2[1], Side.WHITE).score, 4);
  assert.isNull(tt2.get(k1[0], k1[1], Side.WHITE));
  // Confirm k2 was promoted to slot 0: a shallower k4 replaces k3 (slot 1), keeping k2.
  tt2.store(k4[0], k4[1], Side.WHITE, 6, null, 5);
  assert.notNull(tt2.get(k2[0], k2[1], Side.WHITE));
  assert.notNull(tt2.get(k4[0], k4[1], Side.WHITE));
  assert.isNull(tt2.get(k3[0], k3[1], Side.WHITE));
});

addTest('TranspositionTable: probe skips action decode when decode=false', () => {
  const tt = new TranspositionTable(8);
  const out = { score: 0, depth: 0, action: { sentinel: true } };
  const action = { src: [0, 6], dst: [0, 5], type: MoveType.MOVE };
  tt.store(7, 9, Side.WHITE, 2.5, action, 1);

  assert.equals(tt.probe(7, 9, Side.WHITE, 1, out, false), true);
  assert.equals(out.score, 2.5);
  assert.equals(out.depth, 1);
  assert.isNull(out.action);

  assert.equals(tt.probe(7, 9, Side.WHITE, 1, out, true), true);
  assert.deepEquals(out.action, action);
});

addTest('TranspositionTable: skips out-of-range coords, INVALID moveType, and bad depth', () => {
  const tt = new TranspositionTable(8);
  assert.equals(tt.store(1, 2, Side.WHITE, 1, { src: [-1, 0], dst: [0, 0], type: MoveType.MOVE }, 0), false);
  assert.equals(tt.store(1, 2, Side.WHITE, 1, { src: [5, 0], dst: [0, 0], type: MoveType.MOVE }, 0), false);
  assert.equals(tt.store(1, 2, Side.WHITE, 1, { src: [0, 8], dst: [0, 0], type: MoveType.MOVE }, 0), false);
  assert.equals(tt.store(1, 2, Side.WHITE, 1, { src: [0, 0], dst: [4, 8], type: MoveType.MOVE }, 0), false);
  assert.equals(tt.store(1, 2, Side.WHITE, 1, { src: [0, 0], dst: [1, 1], type: MoveType.INVALID }, 0), false);
  assert.equals(tt.store(1, 2, Side.WHITE, 1, { src: [0, 0], dst: [1, 1], type: 'toString' }, 0), false);
  assert.equals(tt.store(1, 2, Side.WHITE, 1, { src: [0.5, 0], dst: [1, 1], type: MoveType.MOVE }, 0), false);
  assert.equals(tt.store(1, 2, Side.WHITE, 1, null, -1), false);
  assert.equals(tt.store(1, 2, Side.WHITE, 1, null, 64), false);
  assert.equals(tt.store(1, 2, Side.WHITE, 1, null, 1.5), false);
  assert.equals(tt.size(), 0);
});

addTest('TranspositionTable: clear, clearSide, and generation wraparound', () => {
  const tt = new TranspositionTable(8);
  tt.store(1, 2, Side.WHITE, 1, null, 0);
  tt.store(3, 4, Side.BLACK, 2, null, 0);
  tt.probe(1, 2, Side.WHITE, 0);
  assert.equals(tt.hits, 1);
  assert.equals(tt.size(), 2);

  tt.clearSide(Side.WHITE);
  assert.equals(tt.size(Side.WHITE), 0);
  assert.equals(tt.size(Side.BLACK), 1);

  tt.clear();
  assert.equals(tt.size(), 0);
  assert.equals(tt.hits, 0);

  for (let i = 0; i < 16; i++) {
    tt.nextGeneration();
  }
  assert.equals(tt.generation, 0);
});

addTest('decodeAction: guards empty, invalid moveType, and out-of-range square indices', () => {
  assert.isNull(decodeAction(0));
  // hasAction = 1 (bit 2), invalid moveTypeCode = 15 (bits 3..6)
  assert.isNull(decodeAction((1 << 2) | (15 << 3)));
  // hasAction = 1, valid moveTypeCode = 0, srcIdx = 40 (out of 0..39)
  assert.isNull(decodeAction((1 << 2) | (40 << 7)));
  // hasAction = 1, valid moveTypeCode = 0, dstIdx = 63 (out of 0..39)
  assert.isNull(decodeAction((1 << 2) | (63 << 13)));
});

addTest('TranspositionTable: round-trips TT_BOUND flags and keeps 1.25 MiB size', () => {
  const defaultTt = new TranspositionTable();
  assert.equals(defaultTt.byteLength, 1310720);

  const tt = new TranspositionTable(8);
  const out = { score: 0, depth: 0, bound: 0, action: null };
  const action = { src: [1, 6], dst: [1, 5], type: MoveType.MOVE };

  [
    [TT_BOUND.EXACT, 10, 1.5],
    [TT_BOUND.LOWER, 11, -3.25],
    [TT_BOUND.UPPER, 12, 7.75]
  ].forEach(([bound, h1, score]) => {
    assert.equals(tt.store(h1, 42, Side.WHITE, score, action, 2, bound), true);
    assert.equals(tt.probe(h1, 42, Side.WHITE, 2, out, true), true);
    assert.equals(out.bound, bound);
    assert.equals(out.score, score);
    assert.equals(out.depth, 2);
    assert.deepEquals(out.action, action);

    const entry = tt.get(h1, 42, Side.WHITE);
    assert.equals(entry.bound, bound);
    assert.equals(entry.score, score);
  });

  // Invalid bounds are rejected.
  assert.equals(tt.store(99, 1, Side.WHITE, 0, null, 1, 0), false);
  assert.equals(tt.store(99, 1, Side.WHITE, 0, null, 1, 4), false);
  assert.equals(tt.store(99, 1, Side.WHITE, 0, null, 1, -1), false);
  assert.equals(tt.store(99, 1, Side.WHITE, 0, null, 1, 1.5), false);
  assert.isNull(tt.get(99, 1, Side.WHITE));
});

addTest('TranspositionTable: prefers EXACT over LOWER/UPPER at equal depth and exposes shallow ttMove', () => {
  const tt = new TranspositionTable(8);
  const k1 = [0x0100, 0x0100]; // bucket 0
  const k2 = [0x0200, 0x0200]; // bucket 0
  const k3 = [0x0300, 0x0300]; // bucket 0
  const bestMove = { src: [2, 6], dst: [2, 5], type: MoveType.MOVE };

  // Same key, equal depth: EXACT must not be overwritten by LOWER/UPPER.
  assert.equals(tt.store(k1[0], k1[1], Side.WHITE, 5, bestMove, 2, TT_BOUND.EXACT), true);
  assert.equals(tt.store(k1[0], k1[1], Side.WHITE, 9, null, 2, TT_BOUND.LOWER), false);
  assert.equals(tt.store(k1[0], k1[1], Side.WHITE, -9, null, 2, TT_BOUND.UPPER), false);
  assert.equals(tt.get(k1[0], k1[1], Side.WHITE).bound, TT_BOUND.EXACT);
  assert.equals(tt.get(k1[0], k1[1], Side.WHITE).score, 5);

  // Different key, equal depth: LOWER does not displace EXACT slot 0 (goes to slot 1).
  assert.equals(tt.store(k2[0], k2[1], Side.WHITE, 12, null, 2, TT_BOUND.LOWER), true);
  assert.equals(tt.store(k3[0], k3[1], Side.WHITE, 13, null, 2, TT_BOUND.UPPER), true);
  assert.notNull(tt.get(k1[0], k1[1], Side.WHITE));
  assert.isNull(tt.get(k2[0], k2[1], Side.WHITE));
  assert.notNull(tt.get(k3[0], k3[1], Side.WHITE));

  // Same key, equal depth: EXACT upgrades LOWER.
  assert.equals(tt.store(k3[0], k3[1], Side.WHITE, 4, bestMove, 2, TT_BOUND.EXACT), true);
  assert.equals(tt.get(k3[0], k3[1], Side.WHITE).bound, TT_BOUND.EXACT);
  assert.equals(tt.get(k3[0], k3[1], Side.WHITE).score, 4);

  // Shallow probe returns false without incrementing hits, yet surfaces decoded ttMove.
  const out = { score: 123, depth: 0, bound: 0, action: null };
  const prevHits = tt.hits;
  assert.equals(tt.probe(k1[0], k1[1], Side.WHITE, 1, out, true), false);
  assert.equals(tt.hits, prevHits);
  assert.equals(out.score, 123);
  assert.equals(out.bound, 0);
  assert.deepEquals(out.action, bestMove);

  // When decode=false, shallow probe leaves out.action untouched.
  out.action = null;
  assert.equals(tt.probe(k1[0], k1[1], Side.WHITE, 1, out, false), false);
  assert.isNull(out.action);
});

addTest('B29 packAction/unpackAction: round-trips all move types and coordinates, rejects invalid', () => {
  assert.equals(packAction(null), NO_PACKED_MOVE);
  assert.equals(packAction(undefined), NO_PACKED_MOVE);
  assert.equals(packAction({ src: [-1, 0], dst: [0, 0], type: MoveType.MOVE }), NO_PACKED_MOVE);
  assert.equals(packAction({ src: [0, 0], dst: [5, 0], type: MoveType.MOVE }), NO_PACKED_MOVE);
  assert.equals(packAction({ src: [0, 0], dst: [0, 0], type: 'BAD' }), NO_PACKED_MOVE);
  assert.isNull(unpackAction(NO_PACKED_MOVE));
  assert.isNull(unpackAction(-5));
  assert.isNull(unpackAction((9 << 12) | 0));
  assert.isNull(unpackAction((MOVE_TYPE_CODE.MOVE << 12) | (40 << 6) | 0));
  assert.isNull(unpackAction((MOVE_TYPE_CODE.MOVE << 12) | (0 << 6) | 40));

  for (let t = 0; t < ALL_VALID_MOVE_TYPES.length; t++) {
    const type = ALL_VALID_MOVE_TYPES[t];
    for (let srcIdx = 0; srcIdx < 40; srcIdx += 7) {
      const dstIdx = (srcIdx + 13) % 40;
      const action = {
        src: [srcIdx % 5, (srcIdx / 5) | 0],
        dst: [dstIdx % 5, (dstIdx / 5) | 0],
        type
      };
      const packed = packAction(action);
      assert.equals(packed >= 0, true);
      assert.equals(packed, (t << 12) | (srcIdx << 6) | dstIdx);
      assert.deepEquals(unpackAction(packed), action);
    }
  }
});

addTest('B29 TranspositionTable.probePacked/storePacked: exact parity with probe/store and shallow hints', () => {
  const tt = new TranspositionTable(16);
  const k1 = [0x12345678, 0x9ABCDEF0];
  const k2 = [0x0F0E0D0C, 0x0B0A0908];
  const action = { src: [2, 6], dst: [2, 4], type: MoveType.MOVE };
  const packed = packAction(action);

  assert.equals(tt.storePacked(k1[0], k1[1], Side.WHITE, 1.25, packed, 3, TT_BOUND.LOWER), true);
  assert.equals(tt.storePacked(k2[0], k2[1], Side.BLACK, -2.5, NO_PACKED_MOVE, 2, TT_BOUND.EXACT), true);
  assert.equals(tt.storePacked(k1[0], k1[1], Side.WHITE, 0, (12 << 12) | 1, 2, TT_BOUND.EXACT), false);

  const pOut = { score: 0, depth: 0, bound: 0, packedMove: NO_PACKED_MOVE };
  const oOut = { score: 0, depth: 0, bound: 0, action: null };

  // Shallow probe returns false but populates packedMove hint.
  assert.equals(tt.probePacked(k1[0], k1[1], Side.WHITE, 2, pOut), false);
  assert.equals(pOut.packedMove, packed);

  // Full hit matches probe() identically.
  assert.equals(tt.probePacked(k1[0], k1[1], Side.WHITE, 3, pOut), true);
  assert.equals(tt.probe(k1[0], k1[1], Side.WHITE, 3, oOut, true), true);
  assert.equals(pOut.score, oOut.score);
  assert.equals(pOut.depth, oOut.depth);
  assert.equals(pOut.bound, oOut.bound);
  assert.deepEquals(unpackAction(pOut.packedMove), oOut.action);

  // NO_PACKED_MOVE entry round-trips cleanly.
  assert.equals(tt.probePacked(k2[0], k2[1], Side.BLACK, 2, pOut), true);
  assert.equals(pOut.score, -2.5);
  assert.equals(pOut.bound, TT_BOUND.EXACT);
  assert.equals(pOut.packedMove, NO_PACKED_MOVE);

  // Complete miss resets out.packedMove to NO_PACKED_MOVE.
  pOut.packedMove = packed;
  assert.equals(tt.probePacked(0x111, 0x222, Side.WHITE, 10, pOut), false);
  assert.equals(pOut.packedMove, NO_PACKED_MOVE);
});

addTest('B131 TranspositionTable3Way: fixed 64B/bucket AoS size, validation, and full parity', () => {
  const defaultTt = new TranspositionTable3Way();
  assert.equals(defaultTt.bucketCount, 32768);
  assert.equals(defaultTt.slotCount, 98304);
  assert.equals(defaultTt.byteLength, 32768 * 64);
  assert.equals(defaultTt.size(), 0);
  assert.equals(defaultTt.generation, 0);

  const engineTt = new TranspositionTable3Way(131072);
  assert.equals(engineTt.byteLength, 131072 * 64); // 8.0 MiB
  assert.throws(() => new TranspositionTable3Way(0));
  assert.throws(() => new TranspositionTable3Way(12));
  assert.throws(() => new TranspositionTable3Way(-4));

  const tt = new TranspositionTable3Way(64);
  const out = { score: 0, depth: 0, bound: 0, action: null };
  const pOut = { score: 0, depth: 0, bound: 0, packedMove: NO_PACKED_MOVE };

  // All 7 move types round-trip cleanly with separate WHITE/BLACK entries.
  ALL_VALID_MOVE_TYPES.forEach((type, idx) => {
    const h1 = 0x80000000 + idx;
    const h2 = 0xF0000000;
    const src = idx % 2 === 0 ? [0, 0] : [4, 7];
    const dst = idx % 2 === 0 ? [4, 7] : [2, 3];
    const action = { src, dst, type };
    const packed = packAction(action);
    assert.equals(tt.store(h1, h2, Side.WHITE, idx + 0.25, action, idx, TT_BOUND.EXACT), true);
    assert.equals(tt.storePacked(h1, h2, Side.BLACK, -(idx + 0.5), packed, idx, TT_BOUND.LOWER), true);

    assert.equals(tt.probe(h1, h2, Side.WHITE, idx, out, true), true);
    assert.equals(out.score, idx + 0.25);
    assert.equals(out.bound, TT_BOUND.EXACT);
    assert.deepEquals(out.action, action);

    assert.equals(tt.probePacked(h1, h2, Side.BLACK, idx, pOut), true);
    assert.equals(pOut.score, -(idx + 0.5));
    assert.equals(pOut.bound, TT_BOUND.LOWER);
    assert.equals(pOut.packedMove, packed);
  });

  // Shallow probe exposes packed hint without incrementing hits.
  const prevHits = tt.hits;
  assert.equals(tt.probePacked(0x80000002, 0xF0000000, Side.BLACK, 1, pOut), false);
  assert.equals(tt.hits, prevHits);
  assert.equals(pOut.packedMove >= 0, true);

  // Full miss clears packedMove.
  assert.equals(tt.probePacked(0x1111, 0x2222, Side.WHITE, 10, pOut), false);
  assert.equals(pOut.packedMove, NO_PACKED_MOVE);

  // Invalid inputs rejected.
  assert.equals(tt.store(1, 2, Side.WHITE, 0, null, -1), false);
  assert.equals(tt.store(1, 2, Side.WHITE, 0, null, 64), false);
  assert.equals(tt.store(1, 2, Side.WHITE, 0, null, 1, 0), false);
  assert.equals(tt.storePacked(1, 2, Side.WHITE, 0, (12 << 12) | 1, 1, TT_BOUND.EXACT), false);
});

addTest('B131 TranspositionTable3Way: 3-way depth/exact/generation replacement and collisions', () => {
  const tt = new TranspositionTable3Way(32);
  // All keys share (h1 ^ h2) === 0 -> bucket 0.
  const k1 = [0x0100, 0x0100];
  const k2 = [0x0200, 0x0200];
  const k3 = [0x0300, 0x0300];
  const k4 = [0x0400, 0x0400];
  const k5 = [0x0500, 0x0500];

  assert.equals(tt.store(k1[0], k1[1], Side.WHITE, 10, null, 1, TT_BOUND.EXACT), true);
  assert.equals(tt.store(k2[0], k2[1], Side.WHITE, 20, null, 2, TT_BOUND.EXACT), true);
  assert.equals(tt.store(k3[0], k3[1], Side.WHITE, 30, null, 3, TT_BOUND.LOWER), true);
  assert.equals(tt.size(), 3);

  // Collision check against full 64-bit tag.
  assert.isNull(tt.get(k1[0] ^ 0x1000, k1[1] ^ 0x1000, Side.WHITE));

  // New shallow entry k4 evicts shallowest live slot k3 (depth 3 LOWER), keeping k1 & k2.
  assert.equals(tt.store(k4[0], k4[1], Side.WHITE, 40, null, 5, TT_BOUND.UPPER), true);
  assert.notNull(tt.get(k1[0], k1[1], Side.WHITE));
  assert.notNull(tt.get(k2[0], k2[1], Side.WHITE));
  assert.isNull(tt.get(k3[0], k3[1], Side.WHITE));
  assert.notNull(tt.get(k4[0], k4[1], Side.WHITE));

  // Same key in same gen ignores shallower update, accepts equal-depth EXACT upgrade.
  assert.equals(tt.store(k1[0], k1[1], Side.WHITE, 99, null, 4, TT_BOUND.EXACT), false);
  assert.equals(tt.store(k4[0], k4[1], Side.WHITE, 41, null, 5, TT_BOUND.EXACT), true);
  assert.equals(tt.get(k4[0], k4[1], Side.WHITE).bound, TT_BOUND.EXACT);
  assert.equals(tt.get(k4[0], k4[1], Side.WHITE).score, 41);

  // Advance gen, refresh k4 only -> k1 & k2 are stale; k5 evicts stale slot, keeping live k4.
  tt.nextGeneration();
  assert.equals(tt.store(k4[0], k4[1], Side.WHITE, 42, null, 5, TT_BOUND.EXACT), true);
  assert.equals(tt.store(k5[0], k5[1], Side.WHITE, 50, null, 6, TT_BOUND.LOWER), true);
  assert.notNull(tt.get(k4[0], k4[1], Side.WHITE));
  assert.notNull(tt.get(k5[0], k5[1], Side.WHITE));
  assert.equals(tt.size(), 3);

  // clearSide and clear work across all 3 ways.
  tt.store(k1[0], k1[1], Side.BLACK, -1, null, 0, TT_BOUND.EXACT);
  tt.clearSide(Side.WHITE);
  assert.equals(tt.size(Side.WHITE), 0);
  assert.equals(tt.size(Side.BLACK), 1);
  tt.clear();
  assert.equals(tt.size(), 0);
  assert.equals(tt.hits, 0);
});
