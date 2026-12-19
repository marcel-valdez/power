// jshint esversion: 6

import {Board} from '../../core/board.mjs';
import {Rook} from '../../core/rook.mjs';
import {King} from '../../core/king.mjs';
import {Knight} from '../../core/knight.mjs';
import {Pawn} from '../../core/pawn.mjs';
import {GameStatus, Side, MoveType} from '../../core/power.common.mjs';
import {addTest, assert} from '../../tests/test_framework.mjs';
import {evaluate, genActions, isPassedPawn} from '../../ai/eval.mjs';
import utils from '../../core/utils.mjs';
import {
  blkPawn, blkKnight, blkRook, blkKing, whtPawn, whtKnight, whtKing, whtRook
} from '../../tests/power_test_utils.mjs';


utils.disableWarning();
addTest('evaluate: Starting board has score of 0.0', () => {
  // given
  const startingBoard = new Board();
  // when
  const actual = evaluate(startingBoard, Side.WHITE);
  // then
  assert.equals(actual, 0.0);
});

addTest(
  'evaluate: evaluate board on a piece basis (white piece, white turn)',
  () => {
    [
      {
        board: [ new Pawn({ side: Side.WHITE }) ],
        score: 1.5
      },
      {
        board: [ new Rook({ side: Side.WHITE }) ],
        score: 8.75
      },
      {
        board: [ new Knight({ side: Side.WHITE }) ],
        score: 4.0
      },
      {
        board: [ new King({ side: Side.WHITE }) ],
        score: ((1*8) + (2.5*2) + (5.0*2))*12
      }
    ].forEach(({ board, score: expected }) => {

      // given
      const startingBoard = new Board({
        squares: board
      });
      // when
      const actual = evaluate(startingBoard, Side.WHITE);
      // then
      assert.equals(actual, expected);
    });
  });

addTest(
  'evaluate: evaluate board on a piece basis (black pieces, white turn)',
  () => {
    [
      {
        board: [ new Pawn({ side: Side.BLACK }) ],
        score: -1.5
      },
      {
        board: [ new Rook({ side: Side.BLACK }) ],
        score: -7.5
      },
      {
        board: [ new Knight({ side: Side.BLACK }) ],
        score: -3.75
      },
      {
        board: [ new King({ side: Side.BLACK }) ],
        score: -(((1*8) + (2.5*2) + (5.0*2))*12)
      }
    ].forEach(({ board, score: expected }) => {

      // given
      const startingBoard = new Board({
        squares: board
      });
      // when
      const actual = evaluate(startingBoard, Side.WHITE);
      // then
      assert.equals(actual, expected);
    });
  });

addTest(
  'evaluate: evaluate board on a piece basis (white piece, black turn)',
  () => {
    [
      {
        board: [ new Pawn({ side: Side.WHITE }) ],
        score: -1.5
      },
      {
        board: [ new Rook({ side: Side.WHITE }) ],
        score: -8.75
      },
      {
        board: [ new Knight({ side: Side.WHITE }) ],
        score: -4
      },
      {
        board: [ new King({ side: Side.WHITE }) ],
        score: -(((1*8) + (2.5*2) + (5.0*2))*12)
      }
    ].forEach(({ board, score: expected }) => {

      // given
      const startingBoard = new Board({
        squares: board
      });
      // when
      const actual = evaluate(startingBoard, Side.BLACK);
      // then
      assert.equals(actual, expected);
    });
  });

addTest(
  'evaluate: evaluate board on a piece basis (black pieces, black turn)',
  () => {
    [
      {
        board: [ new Pawn({ side: Side.BLACK }) ],
        score: 1.5
      },
      {
        board: [ new Rook({ side: Side.BLACK }) ],
        score: 7.5
      },
      {
        board: [ new Knight({ side: Side.BLACK }) ],
        score: 3.75
      },
      {
        board: [ new King({ side: Side.BLACK }) ],
        score: ((1*8) + (2.5*2) + (5.0*2))*12
      }
    ].forEach(({ board, score: expected }) => {

      // given
      const startingBoard = new Board({
        squares: board
      });
      // when
      const actual = evaluate(startingBoard, Side.BLACK);
      // then
      assert.equals(actual, expected);
    });
  });

addTest(
  'evaluate: evaluate board on a piece power basis (power: -1)',
  () => {
    [
      {
        board: [
          new Pawn({ power: -1 })
        ],
        score: 1.25
      },
      {
        board: [ new Rook({ power: -1 }) ],
        score: 7.5
      },
      {
        board: [ new Knight({ power: -1 }) ],
        score: 3.375
      },
      {
        board: [ new King({ power: -1 }) ],
        score: ((1*8) + (2.5*2) + (5.0*2))*10
      }
    ].forEach(({ board, score: expected }) => {

      // given
      const startingBoard = new Board({
        squares: board
      });
      // when
      const actual = evaluate(startingBoard, Side.WHITE);
      // then
      assert.equals(actual, expected);
    });
  });

addTest(
  'evaluate: evaluate board on a piece power basis (power: -2)',
  () => {
    [
      {
        board: [
          new Pawn({ side: Side.BLACK, power: -2 })
        ],
        score: -1.125
      },
      {
        board: [ new Rook({ side: Side.BLACK, power: -2 }) ],
        score: -5.625
      },
      {
        board: [ new Knight({ side: Side.BLACK, power: -2 }) ],
        score: -2.812
      },
      {
        board: [ new King({ side: Side.BLACK, power: -2 }) ],
        // the weaker the king, the more worthwhile it is to attack him
        // but then it also means that the enemy has "more value"
        score: -((1*8) + (2.5*2) + (5.0*2))*9
      }
    ].forEach(({ board, score: expected }) => {

      // given
      const startingBoard = new Board({
        squares: board
      });
      // when
      const actual = evaluate(startingBoard, Side.WHITE);
      // then
      assert.equals(actual, expected);
    });
  });


addTest(
  'computeActions: Gets all possible actions for pawn',
  () => {
    [
      {
        board: [
          [ null, null, null ],
          [ blkPawn(0, 1), null, blkPawn(2, 1) ],
          [ null, whtPawn(1, 2), null ]
        ],
        actions: [
          { src: [1,2], dst: [1,1], type: MoveType.MOVE },
          { src: [1,2], dst: [1,0], type: MoveType.PROMOTION },
          { src: [1,2], dst: [0,1], type: MoveType.ATTACK },
          { src: [1,2], dst: [2,1], type: MoveType.ATTACK }
        ]
      }
    ].map(({ board: squares, actions }) => {
      // given
      const board = new Board({ squares });
      // when
      const actualActions = genActions(board, Side.WHITE);
      // thenn
      assert.deepEquals(actualActions, actions);
    });
  });


addTest(
  'computeActions: Gets all possible actions for knight',
  () => {
    [
      {
        board: [
          [ null, null,           null,           null,           null ],
          [ null, null,           null,           whtKnight(3,1), null ],
          [ null, null,           blkKnight(2,2), whtKnight(3,2), null ],
          [ null, whtKnight(1,3), whtKnight(2,3), null,           null ],
          [ null, null,           null,           null,           null ],
        ],
        actions: [
          { src: [2,2], dst: [2,1], type: MoveType.MOVE },
          { src: [2,2], dst: [3,3], type: MoveType.MOVE },
          { src: [2,2], dst: [1,1], type: MoveType.MOVE },
          { src: [2,2], dst: [1,2], type: MoveType.MOVE },
          { src: [2,2], dst: [2,4], type: MoveType.MOVE },
          { src: [2,2], dst: [4,0], type: MoveType.MOVE },
          { src: [2,2], dst: [4,2], type: MoveType.MOVE },
          { src: [2,2], dst: [0,4], type: MoveType.MOVE },
        ]
      }
    ].map(({ board: squares, actions }) => {
      // given
      const board = new Board({ squares });
      // when
      const actualActions = genActions(board, Side.BLACK);
      // then
      assert.deepEquals(actualActions, actions);
    });
  });

addTest(
  'computeActions: Gets all possible actions for rook',
  () => {
    [
      {
        board: [
          [ null, null, null,         null, null ],
          [ null, null, null,         null, null ],
          [ null, null, null,         null, null ],
          [ null, null, blkRook(2,3), null, whtRook(4,3) ],
          [ null, null, whtRook(2,4), null, null ],
          [ null, null, null,         null, null ],
        ],
        actions: [
          { src: [2,3], dst: [2,4], type: MoveType.ATTACK },
          { src: [2,3], dst: [2,2], type: MoveType.MOVE },
          { src: [2,3], dst: [2,1], type: MoveType.MOVE },
          { src: [2,3], dst: [2,0], type: MoveType.MOVE },
          { src: [2,3], dst: [3,3], type: MoveType.MOVE },
          { src: [2,3], dst: [4,3], type: MoveType.ATTACK },
          { src: [2,3], dst: [1,3], type: MoveType.MOVE },
          { src: [2,3], dst: [0,3], type: MoveType.MOVE },
        ]
      }
    ].map(({ board: squares, actions }) => {
      // given
      const board = new Board({ squares });
      // when
      const actualActions = genActions(board, Side.BLACK);
      // thenn
      assert.deepEquals(actualActions, actions);
    });
  });

addTest(
  'computeActions: Gets all possible actions for king',
  () => {
    [
      {
        board: [
          [ null, null, null,         null, null ],
          [ null, null, null,         null, null ],
          [ null, null, null,         null, null ],
          [ null, null, whtKing(2,3), null, blkRook(4,3) ],
          [ null, null, blkRook(2,4), null, null ],
          [ null, null, null,         null, null ],
        ],
        actions: [
          { src: [2,3], dst: [2,2], type: MoveType.MOVE },
          { src: [2,3], dst: [2,4], type: MoveType.ATTACK },
          { src: [2,3], dst: [3,4], type: MoveType.MOVE },
          { src: [2,3], dst: [3,3], type: MoveType.MOVE },
          { src: [2,3], dst: [3,2], type: MoveType.MOVE },
          { src: [2,3], dst: [1,4], type: MoveType.MOVE },
          { src: [2,3], dst: [1,3], type: MoveType.MOVE },
          { src: [2,3], dst: [1,2], type: MoveType.MOVE },
        ]
      }
    ].map(({ board: squares, actions }) => {
      // given
      const board = new Board({ squares });
      // when
      const actualActions = genActions(board, Side.WHITE);
      // then
      assert.deepEquals(actualActions, actions);
    });
  });

addTest('evaluate: returns 0 for GameStatus.DRAW for both sides', () => {
  // given
  const drawBoard = new Board({
    squares: [[new Rook({ side: Side.WHITE, position: [0, 0] })]],
    gameStatus: GameStatus.DRAW
  });
  // when / then
  assert.equals(evaluate(drawBoard, Side.WHITE), 0);
  assert.equals(evaluate(drawBoard, Side.BLACK), 0);
});

const makeBoard = (pieces, width = 5, height = 8) => {
  const squares = Array.from({ length: height }, () => Array(width).fill(null));
  pieces.forEach((piece) => {
    squares[piece.y][piece.x] = piece;
  });
  return new Board({ squares });
};

addTest('isPassedPawn: returns false for 1D and single-row boards', () => {
  const pawn = new Pawn({ side: Side.WHITE });
  const oneDBoard = new Board({ squares: [ pawn ] });
  const singleRowBoard = new Board({ squares: [[ pawn ]] });

  assert.equals(isPassedPawn(oneDBoard, pawn), false);
  assert.equals(isPassedPawn(singleRowBoard, pawn), false);
});

addTest('isPassedPawn: White pawn passed vs blocked by enemy pawn ahead', () => {
  const pawn = whtPawn(2, 4);

  const openBoard = makeBoard([ pawn ]);
  assert.equals(isPassedPawn(openBoard, pawn), true);

  [
    blkPawn(2, 2), // dx = 0 (directly ahead)
    blkPawn(1, 2), // dx = -1 (ahead-left)
    blkPawn(3, 2), // dx = +1 (ahead-right)
  ].forEach((blocker) => {
    const blockedBoard = makeBoard([ pawn, blocker ]);
    assert.equals(isPassedPawn(blockedBoard, pawn), false);
  });
});

addTest('isPassedPawn: Black pawn passed vs blocked by enemy pawn ahead', () => {
  const pawn = blkPawn(2, 3);

  const openBoard = makeBoard([ pawn ]);
  assert.equals(isPassedPawn(openBoard, pawn), true);

  [
    whtPawn(2, 5), // dx = 0 (directly ahead)
    whtPawn(1, 5), // dx = -1 (ahead-left)
    whtPawn(3, 5), // dx = +1 (ahead-right)
  ].forEach((blocker) => {
    const blockedBoard = makeBoard([ pawn, blocker ]);
    assert.equals(isPassedPawn(blockedBoard, pawn), false);
  });
});

addTest(
  'isPassedPawn: enemy pawn behind, same row, or >= 2 cols away does not block',
  () => {
    const whitePawn = whtPawn(2, 4);
    [
      blkPawn(2, 6), // behind
      blkPawn(1, 4), // same row, adjacent col
      blkPawn(3, 4), // same row, adjacent col
      blkPawn(0, 2), // ahead, dx = -2
      blkPawn(4, 2), // ahead, dx = +2
    ].forEach((other) => {
      const board = makeBoard([ whitePawn, other ]);
      assert.equals(isPassedPawn(board, whitePawn), true);
    });

    const blackPawn = blkPawn(2, 3);
    [
      whtPawn(2, 1), // behind
      whtPawn(1, 3), // same row, adjacent col
      whtPawn(3, 3), // same row, adjacent col
      whtPawn(0, 5), // ahead, dx = -2
      whtPawn(4, 5), // ahead, dx = +2
    ].forEach((other) => {
      const board = makeBoard([ blackPawn, other ]);
      assert.equals(isPassedPawn(board, blackPawn), true);
    });
  });

addTest(
  'isPassedPawn: non-pawn enemies and ally pawns ahead do not block',
  () => {
    const whitePawn = whtPawn(2, 4);
    [
      blkRook(2, 2),
      blkKnight(2, 2),
      blkKing(2, 2),
      whtPawn(2, 2),
      whtPawn(1, 3),
    ].forEach((piece) => {
      const board = makeBoard([ whitePawn, piece ]);
      assert.equals(isPassedPawn(board, whitePawn), true);
    });

    const blackPawn = blkPawn(2, 3);
    [
      whtRook(2, 5),
      whtKnight(2, 5),
      whtKing(2, 5),
      blkPawn(2, 5),
      blkPawn(3, 4),
    ].forEach((piece) => {
      const board = makeBoard([ blackPawn, piece ]);
      assert.equals(isPassedPawn(board, blackPawn), true);
    });
  });

addTest('isPassedPawn: returns false at promotion boundary row', () => {
  const whiteAtTop = whtPawn(2, 0);
  assert.equals(isPassedPawn(makeBoard([ whiteAtTop ]), whiteAtTop), false);

  const blackAtBottom = blkPawn(2, 7);
  assert.equals(isPassedPawn(makeBoard([ blackAtBottom ]), blackAtBottom), false);
});

addTest('evaluate: passed pawn receives +0.5 position multiplier bonus', () => {
  // White pawn at (2, 3): base 1.5 + x(0.25) + y(0.25) = 2.0; passed = +0.5 -> 2.5
  const whitePassedOnly = makeBoard([ whtPawn(2, 3) ]);
  assert.equals(evaluate(whitePassedOnly, Side.WHITE), 2.5);
  assert.equals(evaluate(whitePassedOnly, Side.BLACK), -2.5);

  // White pawn at (2, 3) blocked by Black pawn at (2, 1):
  // whtPawn(2,3): 2.0 (not passed), blkPawn(2,1): 1.5 + x(0.25) + y(0) = 1.75 (not passed)
  // diff = 2.0 - 1.75 = 0.25
  assert.equals(
    evaluate(makeBoard([ whtPawn(2, 3), blkPawn(2, 1) ]), Side.WHITE),
    0.25
  );

  // White pawn at (2, 4) blocked at dx = -1 (1, 2) and dx = +1 (3, 2):
  // whtPawn(2,4): 1.5 + 0.25 + 0.2 = 1.95, blkPawn(1/3, 2): 1.5 + 0.1 + 0.1 = 1.7 -> 0.25
  assert.equals(
    evaluate(makeBoard([ whtPawn(2, 4), blkPawn(1, 2) ]), Side.WHITE),
    0.25
  );
  assert.equals(
    evaluate(makeBoard([ whtPawn(2, 4), blkPawn(3, 2) ]), Side.WHITE),
    0.25
  );

  // Black pawn at (0, 4): base 1.5 + x(0) + y(0.25) = 1.75; passed = +0.5 -> 2.25
  const blackPassedOnly = makeBoard([ blkPawn(0, 4) ]);
  assert.equals(evaluate(blackPassedOnly, Side.BLACK), 2.25);
  assert.equals(evaluate(blackPassedOnly, Side.WHITE), -2.25);

  // Black pawn at (0, 4) blocked by White pawn at (0, 6):
  // blkPawn(0,4): 1.75, whtPawn(0,6): 1.5 + 0 + 0 = 1.5 -> 0.25
  assert.equals(
    evaluate(makeBoard([ blkPawn(0, 4), whtPawn(0, 6) ]), Side.BLACK),
    0.25
  );

  // Black pawn at (2, 3) blocked at dx = -1 (1, 5) and dx = +1 (3, 5):
  // blkPawn(2,3): 1.5 + 0.25 + 0.2 = 1.95, whtPawn(1/3, 5): 1.5 + 0.1 + 0.1 = 1.7 -> 0.25
  assert.equals(
    evaluate(makeBoard([ blkPawn(2, 3), whtPawn(1, 5) ]), Side.BLACK),
    0.25
  );
  assert.equals(
    evaluate(makeBoard([ blkPawn(2, 3), whtPawn(3, 5) ]), Side.BLACK),
    0.25
  );
});

addTest(
  'evaluate and genActions: match baseline on starting, midgame, and 1D boards',
  () => {
    const formatActions = (actions) => actions.map(
      (a) => `${a.src[0]},${a.src[1]}->${a.dst[0]},${a.dst[1]}:${a.type}`
    );

    const starting = new Board();
    assert.equals(evaluate(starting, Side.WHITE), 0);
    assert.equals(evaluate(starting, Side.BLACK), 0);
    assert.deepEquals(formatActions(genActions(starting, Side.WHITE)), [
      '0,6->0,5:MOVE',
      '0,6->0,4:MOVE',
      '1,6->1,5:MOVE',
      '1,6->1,4:MOVE',
      '2,6->2,5:MOVE',
      '2,6->2,4:MOVE',
      '3,6->3,5:MOVE',
      '3,6->3,4:MOVE',
      '4,6->4,5:MOVE',
      '4,6->4,4:MOVE',
      '0,7->0,6:SACRIFICE',
      '0,7->1,7:SACRIFICE',
      '1,7->1,5:MOVE',
      '1,7->3,7:SACRIFICE',
      '1,7->3,5:MOVE',
      '3,7->3,5:MOVE',
      '3,7->1,7:SACRIFICE',
      '3,7->1,5:MOVE',
      '4,7->4,6:SACRIFICE',
      '4,7->3,7:SACRIFICE'
    ]);
    assert.deepEquals(formatActions(genActions(starting, Side.BLACK)), [
      '0,0->0,1:SACRIFICE',
      '0,0->1,0:SACRIFICE',
      '1,0->1,2:MOVE',
      '1,0->3,0:SACRIFICE',
      '1,0->3,2:MOVE',
      '3,0->3,2:MOVE',
      '3,0->1,0:SACRIFICE',
      '3,0->1,2:MOVE',
      '4,0->4,1:SACRIFICE',
      '4,0->3,0:SACRIFICE',
      '0,1->0,2:MOVE',
      '0,1->0,3:MOVE',
      '1,1->1,2:MOVE',
      '1,1->1,3:MOVE',
      '2,1->2,2:MOVE',
      '2,1->2,3:MOVE',
      '3,1->3,2:MOVE',
      '3,1->3,3:MOVE',
      '4,1->4,2:MOVE',
      '4,1->4,3:MOVE'
    ]);

    // Midgame with passed pawns, rooks, knights, kings, attacks, and sacrifices.
    const midgame = makeBoard([
      blkKing(2, 0, 1),
      blkRook(0, 1, 0),
      blkRook(4, 2, -2),
      blkRook(4, 3, -1),
      blkKnight(1, 2, 1),
      blkKnight(0, 5, -1),
      blkPawn(0, 2, 0),
      blkPawn(2, 5, -1),
      blkPawn(3, 5, 1),
      whtRook(0, 3, 2),
      whtRook(2, 2, 3),
      whtKnight(2, 3, 2),
      whtKnight(2, 6, 1),
      whtPawn(1, 4, 0),
      whtPawn(4, 1, 1),
      whtKing(2, 7, 0),
    ]);
    assert.equals(evaluate(midgame, Side.WHITE), -56.425);
    assert.equals(evaluate(midgame, Side.BLACK), 56.425);
    assert.deepEquals(formatActions(genActions(midgame, Side.WHITE)), [
      '4,1->4,0:PROMOTION',
      '2,2->2,1:MOVE',
      '2,2->2,0:ATTACK',
      '2,2->2,3:SACRIFICE',
      '2,2->3,2:MOVE',
      '2,2->4,2:ATTACK',
      '2,2->1,2:ATTACK',
      '0,3->0,2:ATTACK',
      '0,3->0,4:MOVE',
      '0,3->0,5:ATTACK',
      '0,3->1,3:MOVE',
      '0,3->2,3:SACRIFICE',
      '2,3->2,4:MOVE',
      '2,3->3,4:MOVE',
      '2,3->3,3:MOVE',
      '2,3->3,2:MOVE',
      '2,3->1,3:MOVE',
      '2,3->2,1:MOVE',
      '2,3->0,5:ATTACK',
      '2,3->0,1:ATTACK',
      '1,4->1,3:MOVE',
      '1,4->0,3:SACRIFICE',
      '1,4->2,3:SACRIFICE',
      '2,6->3,7:MOVE',
      '2,6->3,6:MOVE',
      '2,6->1,7:MOVE',
      '2,6->1,6:MOVE',
      '2,6->1,5:MOVE',
      '2,6->2,4:MOVE',
      '2,6->4,4:MOVE',
      '2,7->3,7:MOVE',
      '2,7->3,6:MOVE',
      '2,7->1,7:MOVE',
      '2,7->1,6:MOVE'
    ]);
    assert.deepEquals(formatActions(genActions(midgame, Side.BLACK)), [
      '2,0->2,1:MOVE',
      '2,0->3,0:MOVE',
      '2,0->3,1:MOVE',
      '2,0->1,0:MOVE',
      '2,0->1,1:MOVE',
      '0,1->0,2:SACRIFICE',
      '0,1->0,0:MOVE',
      '0,1->1,1:MOVE',
      '0,1->2,1:MOVE',
      '0,1->3,1:MOVE',
      '0,1->4,1:ATTACK',
      '1,2->1,3:MOVE',
      '1,2->1,1:MOVE',
      '1,2->2,1:MOVE',
      '1,2->3,2:MOVE',
      '1,2->3,4:MOVE',
      '4,2->4,3:SACRIFICE',
      '4,2->4,1:ATTACK',
      '4,2->3,2:MOVE',
      '4,2->2,2:ATTACK',
      '4,3->4,4:MOVE',
      '4,3->4,5:MOVE',
      '4,3->4,6:MOVE',
      '4,3->4,7:MOVE',
      '4,3->4,2:SACRIFICE',
      '4,3->3,3:MOVE',
      '4,3->2,3:ATTACK',
      '0,5->0,6:MOVE',
      '0,5->0,4:MOVE',
      '0,5->1,5:MOVE',
      '0,5->1,6:MOVE',
      '0,5->2,3:ATTACK',
      '3,5->3,6:MOVE',
      '3,5->3,7:PROMOTION',
      '3,5->2,6:ATTACK'
    ]);

    // Knight attacking king, rook, weaker knight, and weaker pawn.
    const knightAttacks = makeBoard([
      blkKing(0, 1, 0),
      blkRook(4, 1, 1),
      blkKnight(0, 5, -1),
      blkPawn(4, 5, -2),
      whtPawn(1, 2, 0),
      whtPawn(3, 2, 0),
      blkPawn(1, 4, 0),
      blkPawn(3, 4, 0),
      whtKnight(2, 3, 2),
      whtKing(2, 7, 0),
    ]);
    assert.equals(evaluate(knightAttacks, Side.WHITE), -27.407);
    assert.equals(evaluate(knightAttacks, Side.BLACK), 27.407);
    assert.deepEquals(formatActions(genActions(knightAttacks, Side.WHITE)), [
      '1,2->1,1:MOVE',
      '1,2->1,0:PROMOTION',
      '1,2->0,1:ATTACK',
      '3,2->3,1:MOVE',
      '3,2->3,0:PROMOTION',
      '3,2->4,1:ATTACK',
      '2,3->2,2:MOVE',
      '2,3->2,4:MOVE',
      '2,3->3,3:MOVE',
      '2,3->1,3:MOVE',
      '2,3->4,5:ATTACK',
      '2,3->4,1:ATTACK',
      '2,3->0,5:ATTACK',
      '2,3->0,1:ATTACK',
      '2,7->2,6:MOVE',
      '2,7->3,7:MOVE',
      '2,7->3,6:MOVE',
      '2,7->1,7:MOVE',
      '2,7->1,6:MOVE'
    ]);

    // Synthetic 1D board containing null and undefined entries.
    const oneDBoard = new Board({
      squares: [
        new Rook({ side: Side.WHITE, power: 2 }),
        null,
        new Knight({ side: Side.BLACK, power: -1 }),
        undefined,
        new Pawn({ side: Side.WHITE, power: 1 }),
      ]
    });
    assert.equals(evaluate(oneDBoard, Side.WHITE), 9.25);
    assert.equals(evaluate(oneDBoard, Side.BLACK), -9.25);
    assert.deepEquals(genActions(oneDBoard, Side.WHITE), []);
    assert.deepEquals(genActions(oneDBoard, Side.BLACK), []);
  });
