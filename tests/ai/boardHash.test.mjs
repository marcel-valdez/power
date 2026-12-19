// jshint esversion: 6

import {addTest, assert} from '../../tests/test_framework.mjs';
import {computeBoardHash, computeBoardHashParts} from '../../ai/boardHash.mjs';
import {
  blkPawn, blkKnight, blkRook, whtPawn, whtKnight, whtRook, whtKing
} from '../../tests/power_test_utils.mjs';
import {Board} from '../../core/board.mjs';

function makeMockBoard(squares, enPassant = null) {
  return {
    getRows: () => squares,
    enPassant
  };
}

function assertAllDistinct(boards) {
  const hashes = boards.map((b) => computeBoardHash(b));
  for (let i = 0; i < hashes.length; i++) {
    assert.equals(typeof hashes[i], 'bigint');
    for (let j = i + 1; j < hashes.length; j++) {
      assert.notEquals(
        hashes[i],
        hashes[j],
        `Expected board #${i} and board #${j} to have distinct hashes`);
    }
  }
}

addTest('computeBoardHash: deterministic bigint for single cells', () => {
  const cells = [null, whtPawn(0, 0), blkRook(0, 0), blkKnight(0, 0), whtKing(0, 0)];
  for (const cell of cells) {
    const hashA = computeBoardHash(makeMockBoard([[cell]]));
    const hashB = computeBoardHash(makeMockBoard([[cell]]));
    assert.equals(typeof hashA, 'bigint');
    assert.equals(hashA, hashB);
  }
});

addTest('computeBoardHash: all piece types distinct at col 0', () => {
  assertAllDistinct([
    makeMockBoard([[null]]),
    makeMockBoard([[whtPawn(0, 0)]]),
    makeMockBoard([[whtKnight(0, 0)]]),
    makeMockBoard([[whtRook(0, 0)]]),
    makeMockBoard([[whtKing(0, 0)]])
  ]);
});

addTest('computeBoardHash: all piece types distinct after null', () => {
  assertAllDistinct([
    makeMockBoard([[null, null]]),
    makeMockBoard([[null, whtPawn()]]),
    makeMockBoard([[null, whtKnight()]]),
    makeMockBoard([[null, whtRook()]]),
    makeMockBoard([[null, whtKing()]])
  ]);
});

addTest('computeBoardHash: no cross-row overflow from col 4 null into next row col 0', () => {
  const row0 = [null, null, null, null, null];
  assertAllDistinct([
    makeMockBoard([row0, [null, null, null, null, null]]),
    makeMockBoard([row0, [whtPawn(), null, null, null, null]]),
    makeMockBoard([row0, [whtKnight(), null, null, null, null]]),
    makeMockBoard([row0, [whtRook(), null, null, null, null]]),
    makeMockBoard([row0, [whtKing(), null, null, null, null]])
  ]);
});

addTest('computeBoardHash: 1 row, piece order matters within row', () =>
  checkBoardsHaveDifferentHash(
    [[whtPawn(), whtKing()]],
    [[whtKing(), whtPawn()]]
  ));

addTest(
  'computeBoardHash: 2 rows = [pawn], [king] order matters between rows',
  () =>
    checkBoardsHaveDifferentHash(
      [[whtPawn()], [whtKing()]],
      [[whtKing()], [whtPawn()]]
    ));

addTest('computeBoardHash: side matters', () =>
  checkBoardsHaveDifferentHash(
    [[whtPawn(0, 0)]],
    [[blkPawn(0, 0)]]
  ));

addTest('computeBoardHash: power matters', () => {
  checkBoardsHaveDifferentHash(
    [[whtPawn(0, 0, 1)]],
    [[whtPawn(0, 0, 2)]]
  );
});

addTest('computeBoardHash: negative and high positive powers are distinct', () => {
  const powers = [0, -1, -2, -3, -4, 3, 4];
  assertAllDistinct(powers.map((p) => makeMockBoard([[whtPawn(0, 0, p)]])));
});

addTest('computeBoardHash: canCastle state matters', () => {
  checkBoardsHaveDifferentHash(
    [[whtKing(0, 0)]],
    [[whtKing(0, 0).markMoved()]]
  );
  checkBoardsHaveDifferentHash(
    [[whtRook(0, 0)]],
    [[whtRook(0, 0).markMoved()]]
  );
});

addTest('computeBoardHash: enPassant state matters', () => {
  const squares = [[whtPawn(0, 0)]];
  assertAllDistinct([
    makeMockBoard(squares, null),
    makeMockBoard(squares, whtPawn(2, 3)),
    makeMockBoard(squares, whtPawn(3, 3)),
    makeMockBoard(squares, blkPawn(2, 3))
  ]);
  assert.equals(
    computeBoardHash({ getRows: () => squares }),
    computeBoardHash(makeMockBoard(squares, null)));
});

addTest('computeBoardHash: nulls matter within row', () => {
  checkBoardsHaveDifferentHash(
    [[null, whtPawn(0, 0, 1)]],
    [[whtPawn(0, 0, 1), null]]
  );

  checkBoardsHaveDifferentHash(
    [[whtPawn(0, 0, 1)]],
    [[whtPawn(0, 0, 1), null]]
  );

  checkBoardsHaveDifferentHash(
    [[null, whtPawn(0, 0, 1)]],
    [[whtPawn(0, 0, 1)]]
  );
});

addTest('computeBoardHash: nulls matter between rows', () => {
  checkBoardsHaveDifferentHash(
    [[null], [whtPawn(0, 0, 1)]],
    [[whtPawn(0, 0, 1)], [null]]
  );

  checkBoardsHaveDifferentHash(
    [[whtPawn(0, 0, 1)]],
    [[whtPawn(0, 0, 1)], [null]]
  );

  checkBoardsHaveDifferentHash(
    [[null], [whtPawn(0, 0, 1)]],
    [[whtPawn(0, 0, 1)]]
  );
});

addTest('computeBoardHash: full board is deterministic bigint', () => {
  // given
  const boardA = new Board();
  const boardB = new Board();
  // when
  const hashA = computeBoardHash(boardA);
  const hashB = computeBoardHash(boardB);
  // then
  assert.equals(typeof hashA, 'bigint');
  assert.equals(hashA, hashB);
});

addTest('computeBoardHashParts: matches computeBoardHash exactly and reuses out', () => {
  const out = new Uint32Array(2);
  const boards = [
    new Board(),
    makeMockBoard([[null]]),
    makeMockBoard([[whtPawn(0, 0, -40), whtKnight(1, 0, 45)]], blkPawn(2, 3)),
    makeMockBoard([[whtPawn(0, 0)], null, blkRook(0, 2)], blkPawn(9, 12)),
    makeMockBoard(Array.from({ length: 18 }, () => [null, null, null, null, null, null, null, null, whtPawn()]))
  ];
  for (const board of boards) {
    const ret = computeBoardHashParts(board, out);
    assert.areSame(ret, out);
    const combined = (BigInt(out[0]) << 32n) | BigInt(out[1]);
    assert.equals(combined, computeBoardHash(board));
  }
});

function checkBoardsHaveDifferentHash(squaresA, squaresB) {
  // given
  const boardA = makeMockBoard(squaresA);
  const boardB = makeMockBoard(squaresB);
  // when
  const hashA = computeBoardHash(boardA);
  const hashB = computeBoardHash(boardB);
  // then
  assert.notEquals(hashA, hashB);
}
