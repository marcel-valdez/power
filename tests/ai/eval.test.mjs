// jshint esversion: 6

import {Board} from '../../core/board.mjs';
import {Rook} from '../../core/rook.mjs';
import {King} from '../../core/king.mjs';
import {Knight} from '../../core/knight.mjs';
import {Pawn} from '../../core/pawn.mjs';
import {GameStatus, PieceType, Side, MoveType} from '../../core/power.common.mjs';
import {addTest, assert} from '../../tests/test_framework.mjs';
import {evaluate, evaluateMutable, genActions, genPackedActions, genPackedActionsMutable, isPassedPawn, winOddsFast} from '../../ai/eval.mjs';
import {fromBoard, MutableSearchBoard} from '../../ai/searchBoard.mjs';
import {MOVE_TYPE_CODE, unpackAction} from '../../ai/transpositionTable.mjs';
import {computeWinOdds, EngineOutcome} from '../../core/board.mjs';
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

addTest('evaluate: passed pawn receives progressive rank-based bonus', () => {
  // White pawn at (2, 3): base 1.5 + x(0.25) + y(0.25) = 2.0; passed at y=3 = +0.6 -> 2.6
  const whitePassedOnly = makeBoard([ whtPawn(2, 3) ]);
  assert.equals(evaluate(whitePassedOnly, Side.WHITE), 2.6);
  assert.equals(evaluate(whitePassedOnly, Side.BLACK), -2.6);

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

  // Black pawn at (0, 4): base 1.5 + x(0) + y(0.25) = 1.75; passed at y=4 = +0.6 -> 2.35
  const blackPassedOnly = makeBoard([ blkPawn(0, 4) ]);
  assert.equals(evaluate(blackPassedOnly, Side.BLACK), 2.35);
  assert.equals(evaluate(blackPassedOnly, Side.WHITE), -2.35);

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
    assert.equals(evaluate(midgame, Side.WHITE), -38.775);
    assert.equals(evaluate(midgame, Side.BLACK), 38.775);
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
    assert.equals(evaluate(knightAttacks, Side.WHITE), 0.892);
    assert.equals(evaluate(knightAttacks, Side.BLACK), -0.892);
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
const sortActions = (actions) => actions.slice().sort((a, b) =>
  (a.src[0] - b.src[0]) ||
  (a.src[1] - b.src[1]) ||
  (a.dst[0] - b.dst[0]) ||
  (a.dst[1] - b.dst[1]) ||
  String(a.type).localeCompare(String(b.type))
);

const refRookActionsByComputeMoveType = (board, rook) => {
  const rows = board.getRows();
  if (!Array.isArray(rows[0])) {
    for (let offset = -7; offset <= 7; offset++) {
      if (offset === 0) {
        continue;
      }
      assert.equals(
        rook.computeMoveType(board, rook.x + offset, rook.y),
        MoveType.INVALID
      );
      assert.equals(
        rook.computeMoveType(board, rook.x, rook.y + offset),
        MoveType.INVALID
      );
    }
    return [];
  }

  const actions = [];
  for (let y = 0; y < rows.length; y++) {
    for (let x = 0; x < rows[y].length; x++) {
      const type = rook.computeMoveType(board, x, y);
      if (type !== MoveType.INVALID) {
        actions.push({ src: [rook.x, rook.y], dst: [x, y], type });
      }
    }
  }
  return actions;
};

const refRoundToMillis = (number) => Math.trunc(number * 1000) / 1000;

const refPieceScore = {
  [PieceType.PAWN]: 1.0,
  [PieceType.KNIGHT]: 2.5,
  [PieceType.ROOK]: 5.0,
  [PieceType.KING]: ((1*8) + (2.5*2) + (5.0*2)) * 8,
};

const refRookXYMultiplier = (rook) => {
  let horizontal = 0;
  let vertical = 0;
  if (rook.x === 2) {
    horizontal += 0.25;
  } else if (rook.x === 1 || rook.x === 3) {
    horizontal += 0.1;
  }
  if (rook.side === Side.WHITE) {
    if (rook.y === 0) {
      vertical += 0.25;
    } else if (rook.y === 1) {
      vertical += 0.5;
    }
  } else {
    if (rook.y === 7) {
      vertical += 0.25;
    } else if (rook.y === 6) {
      vertical += 0.5;
    }
  }
  return horizontal + vertical;
};

const refKnightXYMultiplier = (knight) => {
  let horizontal = 0;
  let vertical = 0;
  if (knight.x === 2) {
    horizontal += 0.25;
  } else if (knight.x === 1 || knight.x === 3) {
    horizontal += 0.1;
  }
  if (knight.side === Side.WHITE) {
    if (knight.y === 0) {
      vertical += 0.1;
    } else if (knight.y === 1 || knight.y === 3) {
      vertical += 0.33;
    } else if (knight.y === 2) {
      vertical += 0.5;
    }
  } else {
    if (knight.y === 7) {
      vertical += 0.1;
    } else if (knight.y === 6 || knight.y === 4) {
      vertical += 0.33;
    } else if (knight.y === 5) {
      vertical += 0.5;
    }
  }
  return horizontal + vertical;
};

const refPawnXYMultiplier = (pawn) => {
  let horizontal = 0;
  let vertical = 0;
  if (pawn.x === 2) {
    horizontal += 0.25;
  } else if (pawn.x === 1 || pawn.x === 3) {
    horizontal += 0.1;
  }
  if (pawn.side === Side.WHITE) {
    if (pawn.y === 5) {
      vertical += 0.1;
    } else if (pawn.y === 4) {
      vertical += 0.2;
    } else if (pawn.y === 3) {
      vertical += 0.25;
    } else if (pawn.y === 2) {
      vertical += 0.33;
    } else if (pawn.y === 1) {
      vertical += 0.5;
    }
  } else {
    if (pawn.y === 2) {
      vertical += 0.1;
    } else if (pawn.y === 3) {
      vertical += 0.2;
    } else if (pawn.y === 4) {
      vertical += 0.25;
    } else if (pawn.y === 5) {
      vertical += 0.33;
    } else if (pawn.y === 6) {
      vertical += 0.5;
    }
  }
  return horizontal + vertical;
};

const refPawnTacticalForStd8x5 = (board, pawn, promoCounts = null) => {
  const rows = board.getRows();
  const isStd = rows.length === 8 && rows.every((r) => Array.isArray(r) && r.length === 5);
  if (!isStd || pawn.type !== PieceType.PAWN) {
    return 0;
  }
  const isWhite = pawn.side === Side.WHITE;
  const promoY = isWhite ? 0 : 7;
  if (pawn.y === promoY) {
    return 0;
  }
  const dirY = isWhite ? -1 : 1;
  const frontY = pawn.y + dirY;
  const frontRow = rows[frontY];
  const frontPiece = frontRow[pawn.x];
  const basePromo = pawn.side === board.sideToMove ? 4.0 : 1.5;

  let canPromoQuiet = false;
  let bestPromoAttackOdds = 0;
  let bestAllyKnightBonus = 0;
  for (let ty = 0; ty < 8; ty++) {
    for (let tx = 0; tx < 5; tx++) {
      const m = pawn.computeMoveType(board, tx, ty);
      if (m === MoveType.PROMOTION) {
        const dst = rows[ty][tx];
        if (!dst || dst.side !== pawn.side || dst.type === PieceType.PAWN) {
          canPromoQuiet = true;
        } else if (dst.type === PieceType.KNIGHT && dst.power < 2) {
          const baseKnightPromo = pawn.side === board.sideToMove ? 1.5 : 0.5;
          const kb = dst.power <= 0 ? baseKnightPromo : baseKnightPromo * 0.5;
          if (kb > bestAllyKnightBonus) bestAllyKnightBonus = kb;
        }
      } else if (m === MoveType.PROMOTION_ATTACK) {
        const def = rows[ty][tx];
        const odds = def.type === PieceType.PAWN
          ? 1.0
          : (def.type === PieceType.KING
            ? computeWinOdds(0, def.power)
            : computeWinOdds(pawn.power, def.power));
        if (odds > bestPromoAttackOdds) {
          bestPromoAttackOdds = odds;
        }
      }
    }
  }

  let bonus = 0;
  if (canPromoQuiet) {
    if (promoCounts) {
      if (isWhite) promoCounts.w++;
      else promoCounts.b++;
    }
    if (pawn.power < 0) {
      bonus = basePromo + 0.5;
    } else if (pawn.power >= 2) {
      bonus = Math.max(0.5, basePromo - Math.min(pawn.power - 1, 3) * 0.5);
    } else {
      bonus = basePromo;
    }
  } else {
    if (bestPromoAttackOdds > 0) {
      bonus = basePromo * bestPromoAttackOdds + (pawn.power < 0 ? 0.5 * bestPromoAttackOdds : 0);
    }
    if (bestAllyKnightBonus > bonus) {
      bonus = bestAllyKnightBonus;
    }
  }

  if (frontPiece !== null && frontPiece !== undefined) {
    const left = pawn.x > 0 ? frontRow[pawn.x - 1] : null;
    const right = pawn.x < 4 ? frontRow[pawn.x + 1] : null;
    const hasDiagEnemy =
      (left !== null && left !== undefined && left.side !== pawn.side) ||
      (right !== null && right !== undefined && right.side !== pawn.side);
    if (!hasDiagEnemy) {
      bonus -= 0.3;
    }
  }
  return bonus;
};

const refPassedPawnHmTableW = [0, 2000, 1600, 1200, 900, 600, 400, 0];
const refPassedPawnBonus = (pawn) => {
  if (pawn.y < 0 || pawn.y > 7) {
    return 0.5;
  }
  const hm = pawn.side === Side.WHITE
    ? refPassedPawnHmTableW[pawn.y]
    : refPassedPawnHmTableW[7 - pawn.y];
  return hm / 2000;
};
const refKingEgFileHm = [0, 200, 400, 200, 0];
const refKingEgRankHmW = [400, 600, 800, 800, 600, 400, 200, 0];
const refKingEgHm = (isWhite, x, y) => (
  refKingEgFileHm[x] + refKingEgRankHmW[isWhite ? y : (7 - y)]
);
const refKingMgRankHmW = [-2000, -2000, -2000, -2000, -2000, -1300, -600, 0];
const refKingMgHm = (isWhite, y) => refKingMgRankHmW[isWhite ? y : (7 - y)];
const refTradeDownHm = (board, majorMinorCount) => {
  if (majorMinorCount >= 6) return 0;
  let wNK = 0, bNK = 0, mat = 0;
  for (const row of board.getRows()) {
    if (!Array.isArray(row)) continue;
    for (const pc of row) {
      if (!pc || pc.type === PieceType.KING) continue;
      const v = pc.type === PieceType.ROOK ? 5 : (pc.type === PieceType.KNIGHT ? 3 : 1);
      if (pc.side === Side.WHITE) { wNK++; mat += v; } else { bNK++; mat -= v; }
    }
  }
  if (wNK === 0 || bNK === 0) return 0;
  if (mat >= 4) return (6 - majorMinorCount) * 400;
  if (mat <= -4) return -(6 - majorMinorCount) * 400;
  return 0;
};
const refKingBatteryHm = (board, stmBlack) => {
  const rows = board.getRows();
  let wK = null, bK = null;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 5; x++) {
      const p = rows[y][x];
      if (p && p.type === PieceType.KING) {
        if (p.side === Side.WHITE) wK = p;
        else bK = p;
      }
    }
  }
  const wAtk = bK ? genActions(board, Side.WHITE).filter((a) =>
    (a.type === MoveType.ATTACK || a.type === MoveType.PROMOTION_ATTACK) &&
    a.dst[0] === bK.x && a.dst[1] === bK.y &&
    rows[a.src[1]][a.src[0]].type !== PieceType.KING).length : 0;
  const bAtk = wK ? genActions(board, Side.BLACK).filter((a) =>
    (a.type === MoveType.ATTACK || a.type === MoveType.PROMOTION_ATTACK) &&
    a.dst[0] === wK.x && a.dst[1] === wK.y &&
    rows[a.src[1]][a.src[0]].type !== PieceType.KING).length : 0;
  let hm = 0;
  if (wAtk >= 2) hm += stmBlack ? 2000 : 5000;
  else if (wAtk === 1 && bK && bK.power < 0 && !stmBlack) hm += 2000;
  if (bAtk >= 2) hm -= stmBlack ? 5000 : 2000;
  else if (bAtk === 1 && wK && wK.power < 0 && stmBlack) hm -= 2000;
  return hm;
};

const refEvaluateWithComputeMoveType = (board, side) => {
  const rows = board.getRows();
  const isStd = rows.length === 8 && rows.every((r) => Array.isArray(r) && r.length === 5);
  const pieces = rows.flat(2).filter((p) => p !== null && p !== undefined);
  const promoCounts = { w: 0, b: 0 };
  let majorMinorCount = 0;
  let wKingEgHm = 0;
  let bKingEgHm = 0;
  let wKingMgHm = 0;
  let bKingMgHm = 0;
  let wKingSq = -1;
  let bKingSq = -1;
  let wKingPow = 0;
  let bKingPow = 0;
  let wKingAtk = 0;
  let bKingAtk = 0;
  const total = pieces.reduce((sum, piece) => {
    let posMultiplier = 0;
    if (piece.type === PieceType.KING) {
      if (isStd) {
        if (piece.side === Side.WHITE) {
          wKingSq = piece.y * 5 + piece.x;
          wKingPow = piece.power;
          wKingEgHm += refKingEgHm(true, piece.x, piece.y);
          wKingMgHm += refKingMgHm(true, piece.y);
        } else {
          bKingSq = piece.y * 5 + piece.x;
          bKingPow = piece.power;
          bKingEgHm += refKingEgHm(false, piece.x, piece.y);
          bKingMgHm += refKingMgHm(false, piece.y);
        }
      }
    } else if (piece.type === PieceType.ROOK) {
      majorMinorCount++;
      const actions = refRookActionsByComputeMoveType(board, piece);
      const useful = actions
        .filter((a) => a.type === MoveType.ATTACK)
        .reduce((acc, { dst: [tx, ty] }) => {
          const defender = board.getPieceAt(tx, ty);
          if (defender.type === PieceType.KING) {
            return acc + 4;
          }
          if (defender.type === PieceType.ROOK && defender.power < piece.power) {
            return acc + (piece.power - defender.power) * 2;
          }
          if (defender.type === PieceType.KNIGHT && defender.power < piece.power) {
            return acc + (piece.power - defender.power);
          }
          return acc;
        }, 0);
      posMultiplier =
        (((actions.length + useful) / 20.0) / 2.0) + refRookXYMultiplier(piece);
    } else if (piece.type === PieceType.KNIGHT) {
      majorMinorCount++;
      const actions = genActions(board, piece.side).filter(
        (a) => a.src[0] === piece.x && a.src[1] === piece.y
      );
      const useful = actions
        .filter((a) => a.type === MoveType.ATTACK)
        .reduce((acc, { dst: [tx, ty] }) => {
          const defender = board.getPieceAt(tx, ty);
          if (defender.type === PieceType.ROOK) {
            return acc + 2 + (Math.max(0, piece.power - defender.power) * 3);
          }
          if (defender.type === PieceType.KING) {
            return acc + 4;
          }
          if (defender.type === PieceType.KNIGHT && defender.power < piece.power) {
            return acc + (piece.power - defender.power) * 2;
          }
          if (defender.type === PieceType.PAWN && defender.power < piece.power) {
            return acc + (piece.power - defender.power);
          }
          return acc;
        }, 0);
      posMultiplier =
        refKnightXYMultiplier(piece) + (((actions.length + useful) / 20.0) / 2.0);
    } else if (piece.type === PieceType.PAWN) {
      const tb = refPawnTacticalForStd8x5(board, piece, promoCounts);
      const rawPassed = isPassedPawn(board, piece) ? refPassedPawnBonus(piece) : 0;
      posMultiplier =
        refPawnXYMultiplier(piece) +
        (tb === -0.3 ? rawPassed * 0.5 : rawPassed) +
        tb;
    }

    const mult = refRoundToMillis(
      1 + computeWinOdds(piece.power, 0) + posMultiplier
    );
    const val = refPieceScore[piece.type] * mult;
    return sum + (piece.side === side ? val : -val);
  }, 0);

  const stmBlack = board.sideToMove === Side.BLACK;
  const wFork = promoCounts.w >= 2 ? (stmBlack ? 2.0 : 1.0) : 0;
  const bFork = promoCounts.b >= 2 ? (stmBlack ? 1.0 : 2.0) : 0;
  const kNet = isStd
    ? (majorMinorCount <= 2 ? (wKingEgHm - bKingEgHm) / 2000 : (wKingMgHm - bKingMgHm) / 2000) + refKingBatteryHm(board, stmBlack) / 2000
    : 0;
  let score = total + (side === Side.WHITE ? (wFork - bFork + kNet) : (bFork - wFork - kNet));
  if (isStd) { const td = refTradeDownHm(board, majorMinorCount) / 2000; score += side === Side.WHITE ? td : -td; }
  return refRoundToMillis(score);
};

addTest(
  'rook ray-casting: differential check vs Rook.computeMoveType for genActions and evaluate',
  () => {
    const scenarios = [
      {
        name: '1D synthetic white rook',
        board: new Board({ squares: [ new Rook({ side: Side.WHITE, power: 1 }) ] }),
      },
      {
        name: '1D synthetic black rook',
        board: new Board({ squares: [ new Rook({ side: Side.BLACK, power: -1 }) ] }),
      },
      {
        name: 'open rays on 5x8 center',
        board: makeBoard([ whtRook(2, 4) ]),
      },
      {
        name: 'open rays on 8x8 corner (0,0)',
        board: makeBoard([ blkRook(0, 0) ], 8, 8),
      },
      {
        name: 'open rays on 8x8 corner (7,7)',
        board: makeBoard([ whtRook(7, 7) ], 8, 8),
      },
      {
        name: 'blocked rays with friendly non-King (SACRIFICE) and pieces behind',
        board: makeBoard([
          whtRook(2, 4),
          whtPawn(2, 2),
          blkKing(2, 0),   // behind friendly pawn - unreachable
          whtKnight(2, 6),
          blkRook(2, 7),   // behind friendly knight - unreachable
          whtRook(4, 4),
          whtPawn(0, 4),
        ]),
      },
      {
        name: 'friendly KING excluded and stops ray',
        board: makeBoard([
          whtRook(2, 4),
          whtKing(2, 5),
          blkPawn(2, 7),   // behind friendly king - unreachable
          whtKing(1, 4),
          blkRook(0, 4),   // behind friendly king - unreachable
        ]),
      },
      {
        name: 'enemy KING, weaker/equal/stronger ROOK and KNIGHT, PAWN (ATTACK stops ray)',
        board: makeBoard([
          new Rook({ side: Side.WHITE, position: [2, 4], power: 2 }),
          new King({ side: Side.BLACK, position: [0, 4], power: 0 }),
          new Rook({ side: Side.BLACK, position: [2, 2], power: 0 }),
          new Rook({ side: Side.BLACK, position: [2, 0], power: 0 }), // behind rook
          new Knight({ side: Side.BLACK, position: [4, 4], power: 0 }),
          new Pawn({ side: Side.BLACK, position: [2, 6], power: 0 }),
          new Pawn({ side: Side.BLACK, position: [2, 7], power: 0 }), // behind pawn
        ]),
      },
      {
        name: 'black rook attacking equal and stronger enemy rook/knight',
        board: makeBoard([
          new Rook({ side: Side.BLACK, position: [2, 3], power: 1 }),
          new Rook({ side: Side.WHITE, position: [2, 1], power: 1 }),
          new Rook({ side: Side.WHITE, position: [2, 5], power: 3 }),
          new Knight({ side: Side.WHITE, position: [0, 3], power: 1 }),
          new Knight({ side: Side.WHITE, position: [4, 3], power: 2 }),
        ]),
      },
    ];

    scenarios.forEach(({ board }) => {
      const rooks = board.getRows()
        .flat(2)
        .filter((p) => p !== null && p !== undefined && p.type === PieceType.ROOK);

      [Side.WHITE, Side.BLACK].forEach((side) => {
        const expectedRookActions = sortActions(
          rooks
            .filter((r) => r.side === side)
            .map((r) => refRookActionsByComputeMoveType(board, r))
            .flat(1)
        );
        const actualRookActions = sortActions(
          genActions(board, side).filter((a) =>
            rooks.some((r) => r.side === side && r.x === a.src[0] && r.y === a.src[1])
          )
        );
        assert.deepEquals(actualRookActions, expectedRookActions);
        assert.equals(
          evaluate(board, side),
          refEvaluateWithComputeMoveType(board, side)
        );
      });
    });

    // Explicitly lock in exact Rook usefulAttackCount math:
    // ((actionsCount + usefulAttackCount) / 20.0) / 2.0
    // White rook (power 2) at (2, 4):
    //   up: (2,3) MOVE, (2,2) ATTACK blkRook(0) -> useful +4
    //   down: (2,5) MOVE, (2,6) friendly KING -> excluded, stops ray
    //   right: (3,4) MOVE, (4,4) ATTACK blkKnight(0) -> useful +2
    //   left: (1,4) MOVE, (0,4) ATTACK blkKing -> useful +4
    // actionsCount = 7, useful = 10 -> movementMult = (7 + 10)/40 = 0.425
    // xyMult = 0.25 -> mult = 1 + 0.875 + 0.425 + 0.25 = 2.55 -> score = 12.75
    const formulaBoard = makeBoard([
      new Rook({ side: Side.WHITE, position: [2, 4], power: 2 }),
      new King({ side: Side.WHITE, position: [2, 6], power: 0 }),
      new Rook({ side: Side.BLACK, position: [2, 2], power: 0 }),
      new Knight({ side: Side.BLACK, position: [4, 4], power: 0 }),
      new King({ side: Side.BLACK, position: [0, 4], power: 0 }),
    ]);
    assert.deepEquals(
      sortActions(genActions(formulaBoard, Side.WHITE).filter((a) => a.src[0] === 2 && a.src[1] === 4)),
      sortActions([
        { src: [2, 4], dst: [2, 3], type: MoveType.MOVE },
        { src: [2, 4], dst: [2, 2], type: MoveType.ATTACK },
        { src: [2, 4], dst: [2, 5], type: MoveType.MOVE },
        { src: [2, 4], dst: [3, 4], type: MoveType.MOVE },
        { src: [2, 4], dst: [4, 4], type: MoveType.ATTACK },
        { src: [2, 4], dst: [1, 4], type: MoveType.MOVE },
        { src: [2, 4], dst: [0, 4], type: MoveType.ATTACK },
      ])
    );
    // Expected total for WHITE:
    //   whtRook(2,4,p=2):   5.0 * (1 + 0.875 + 0.425 + 0.25) = +12.75
    //   whtKing(2,6,p=0):   184 * 1.5 = +276 (B132 MG penalty at y=6: -0.30)
    //   blkRook(2,2,p=0):   -5.0 * (1 + 0.5 + 0.2 + 0.25) = -9.75
    //   blkKnight(4,4,p=0): -2.5 * (1 + 0.5 + 0.33 + 0.125) = -4.8875
    //                       (5 single-square moves; 2-square moves lack a piece to jump)
    //   blkKing(0,4,p=0):   -184 * 1.5 = -276 (B132 MG penalty at y=4: -1.00 -> net +0.70)
    //   total = trunc(-1.1875 * 1000) / 1000 = -1.187
    assert.equals(evaluate(formulaBoard, Side.WHITE), -1.187);
    assert.equals(
      evaluate(formulaBoard, Side.WHITE),
      refEvaluateWithComputeMoveType(formulaBoard, Side.WHITE)
    );
  }
);
addTest('evaluate: open Rook mobility multiplier scales actions by 1/40', () => {
  // Single open White Rook at (2, 3) on 8x5 board:
  // actionsCount = 11, usefulAttackCount = 0, xyMultiplier = 0.25
  // 5.0 * (1 + 0.5 + 0.25 + 11/40) = 5.0 * 2.025 = 10.125
  const openRookBoard = makeBoard([ whtRook(2, 3) ]);
  assert.equals(evaluate(openRookBoard, Side.WHITE), 10.125);
});

addTest('evaluate: Rook mobility multiplier scales useful attacks with actions by 1/40', () => {
  // White Rook (power 0) at (2, 3) attacking weaker Black Rook (power -1) at (2, 1):
  // White Rook: actionsCount = 10, usefulAttackCount = 2, xy = 0.25, winOdds = 0.5
  //   -> 5.0 * (1 + 0.5 + 0.25 + (10 + 2) / 40) = 5.0 * 2.05 = 10.25
  // Black Rook: actionsCount = 7, usefulAttackCount = 0, xy = 0.25, winOdds = 0.25
  //   -> 5.0 * (1 + 0.25 + 0.25 + 7 / 40) = 5.0 * 1.675 = 8.375
  // Net for White: 10.25 - 8.375 = 1.875
  const attackRookBoard = makeBoard([ whtRook(2, 3), blkRook(2, 1, -1) ]);
  assert.equals(evaluate(attackRookBoard, Side.WHITE), 1.875);
});

const refAllActionsByComputeMoveType = (board, side) => {
  const rows = board.getRows();
  if (!Array.isArray(rows[0])) {
    return [];
  }
  const actions = [];
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    if (!Array.isArray(row)) {
      continue;
    }
    for (let x = 0; x < row.length; x++) {
      const piece = row[x];
      if (piece === null || piece === undefined || piece.side !== side) {
        continue;
      }
      for (let ty = 0; ty < rows.length; ty++) {
        const targetRow = rows[ty];
        if (!Array.isArray(targetRow)) {
          continue;
        }
        for (let tx = 0; tx < targetRow.length; tx++) {
          const type = piece.computeMoveType(board, tx, ty);
          if (type !== MoveType.INVALID) {
            actions.push({ src: [x, y], dst: [tx, ty], type });
          }
        }
      }
    }
  }
  return actions;
};

const refFullEvaluate = (board, side) => {
  if (board.gameStatus !== GameStatus.IN_PROGRESS) {
    return evaluate(board, side);
  }
  const rows = board.getRows();
  const isStd = rows.length === 8 && rows.every((r) => Array.isArray(r) && r.length === 5);
  const promoCounts = { w: 0, b: 0 };
  let majorMinorCount = 0;
  let wKingEgHm = 0;
  let bKingEgHm = 0;
  let wKingMgHm = 0;
  let bKingMgHm = 0;
  let wKingSq = -1;
  let bKingSq = -1;
  let wKingPow = 0;
  let bKingPow = 0;
  let wKingAtk = 0;
  let bKingAtk = 0;
  let total = 0;
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const items = Array.isArray(row) ? row : [row];
    for (let c = 0; c < items.length; c++) {
      const piece = items[c];
      if (piece === null || piece === undefined) {
        continue;
      }
      let posMult = 0;
      if (Array.isArray(rows[0])) {
        if (piece.type === PieceType.KING) {
          if (isStd) {
            if (piece.side === Side.WHITE) {
              wKingSq = piece.y * 5 + piece.x;
              wKingPow = piece.power;
              wKingEgHm += refKingEgHm(true, piece.x, piece.y);
              wKingMgHm += refKingMgHm(true, piece.y);
            } else {
              bKingSq = piece.y * 5 + piece.x;
              bKingPow = piece.power;
              bKingEgHm += refKingEgHm(false, piece.x, piece.y);
              bKingMgHm += refKingMgHm(false, piece.y);
            }
          }
        } else if (piece.type === PieceType.ROOK) {
          majorMinorCount++;
          const acts = refRookActionsByComputeMoveType(board, piece);
          let useful = 0;
          for (const a of acts) {
            if (a.type === MoveType.ATTACK) {
              const def = board.getPieceAt(a.dst[0], a.dst[1]);
              if (def.type === PieceType.KING) {
                useful += 4;
              } else if (def.type === PieceType.ROOK && def.power < piece.power) {
                useful += (piece.power - def.power) * 2;
              } else if (def.type === PieceType.KNIGHT && def.power < piece.power) {
                useful += piece.power - def.power;
              }
            }
          }
          posMult = refRookXYMultiplier(piece) + (((acts.length + useful) / 20.0) / 2.0);
        } else if (piece.type === PieceType.KNIGHT) {
          majorMinorCount++;
          const acts = refAllActionsByComputeMoveType(board, piece.side).filter(
            (a) => a.src[0] === piece.x && a.src[1] === piece.y
          );
          let useful = 0;
          for (const a of acts) {
            if (a.type === MoveType.ATTACK) {
              const def = board.getPieceAt(a.dst[0], a.dst[1]);
              if (def.type === PieceType.ROOK) {
                useful += 2 + (Math.max(0, piece.power - def.power) * 3);
              } else if (def.type === PieceType.KING) {
                useful += 4;
              } else if (def.type === PieceType.KNIGHT && def.power < piece.power) {
                useful += (piece.power - def.power) * 2;
              } else if (def.type === PieceType.PAWN && def.power < piece.power) {
                useful += piece.power - def.power;
              }
            }
          }
          posMult = refKnightXYMultiplier(piece) + (((acts.length + useful) / 20.0) / 2.0);
        } else if (piece.type === PieceType.PAWN) {
          const tb = refPawnTacticalForStd8x5(board, piece, promoCounts);
          const rawPassed = isPassedPawn(board, piece) ? refPassedPawnBonus(piece) : 0;
          posMult =
            refPawnXYMultiplier(piece) +
            (tb === -0.3 ? rawPassed * 0.5 : rawPassed) +
            tb;
        }
      } else {
        if (piece.type === PieceType.ROOK) {
          posMult = refRookXYMultiplier(piece);
        } else if (piece.type === PieceType.KNIGHT) {
          posMult = refKnightXYMultiplier(piece);
        } else if (piece.type === PieceType.PAWN) {
          posMult = refPawnXYMultiplier(piece);
        }
      }
      const mult = refRoundToMillis(1 + computeWinOdds(piece.power, 0) + posMult);
      const val = refPieceScore[piece.type] * mult;
      total += piece.side === side ? val : -val;
    }
  }
  const stmBlack = board.sideToMove === Side.BLACK;
  const wFork = promoCounts.w >= 2 ? (stmBlack ? 2.0 : 1.0) : 0;
  const bFork = promoCounts.b >= 2 ? (stmBlack ? 1.0 : 2.0) : 0;
  const kNet = isStd
    ? (majorMinorCount <= 2 ? (wKingEgHm - bKingEgHm) / 2000 : (wKingMgHm - bKingMgHm) / 2000) + refKingBatteryHm(board, stmBlack) / 2000
    : 0;
  total += side === Side.WHITE ? (wFork - bFork + kNet) : (bFork - wFork - kNet);
  if (isStd) { const td = refTradeDownHm(board, majorMinorCount) / 2000; total += side === Side.WHITE ? td : -td; }
  return refRoundToMillis(total);
};

addTest('inlined move-gen and fast isPassedPawn: differential parity vs core computeMoveType', () => {
  const makeBoardWithEp = (pieces, enPassant = null) => {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    pieces.forEach((p) => { squares[p.y][p.x] = p; });
    return new Board({ squares, enPassant });
  };

  const epBlkPawn = blkPawn(2, 3, 1);
  const epWhtPawn = whtPawn(1, 4, 0);

  const scenarios = [
    { name: 'starting board', board: new Board() },
    {
      name: 'castling permutations (both sides, blocked, moved rook/king)',
      board: makeBoard([
        new Rook({ position: [0, 0], side: Side.BLACK, canCastle: true }),
        new King({ position: [2, 0], side: Side.BLACK, canCastle: true }),
        new Rook({ position: [4, 0], side: Side.BLACK, canCastle: false }),
        new Rook({ position: [0, 7], side: Side.WHITE, canCastle: true }),
        new King({ position: [2, 7], side: Side.WHITE, canCastle: true }),
        new Knight({ position: [3, 7], side: Side.WHITE }), // blocks kingside
        new Rook({ position: [4, 7], side: Side.WHITE, canCastle: true }),
      ]),
    },
    {
      name: 'knight stepping stones (ally, foe, king exclusion, corners, empty)',
      board: makeBoard([
        new Knight({ position: [2, 3], side: Side.WHITE, power: 2 }),
        new Pawn({ position: [2, 2], side: Side.WHITE }), // vertical stone
        new King({ position: [2, 1], side: Side.WHITE }), // ally king 2-step excluded
        new Knight({ position: [3, 3], side: Side.BLACK }), // horizontal stone
        new Rook({ position: [4, 3], side: Side.BLACK, power: 0 }), // 2-step attack rook
        new Pawn({ position: [1, 4], side: Side.WHITE }), // diag stone
        new Pawn({ position: [0, 5], side: Side.WHITE }), // 2-step sacrifice
        new Pawn({ position: [3, 4], side: Side.BLACK }), // diag stone
        new King({ position: [4, 5], side: Side.BLACK, power: -1 }), // 2-step attack king
        new Pawn({ position: [1, 2], side: Side.WHITE }), // diag stone
        new Knight({ position: [0, 1], side: Side.BLACK, power: 0 }), // 2-step attack knight
        new Pawn({ position: [3, 2], side: Side.BLACK }), // diag stone
        new Pawn({ position: [4, 1], side: Side.BLACK, power: 3 }), // 2-step attack stronger pawn
        new Knight({ position: [0, 0], side: Side.BLACK, power: -1 }), // corner knight
      ]),
    },
    {
      name: 'pawn double-step promotions, blocked, friendly king diag, promo attack',
      board: makeBoard([
        new King({ position: [0, 0], side: Side.BLACK }),
        new Rook({ position: [2, 0], side: Side.BLACK }),
        new Pawn({ position: [1, 1], side: Side.WHITE, power: 1 }), // promo-attack king + promo-attack rook + promo
        new Pawn({ position: [3, 2], side: Side.WHITE }), // 2-step promo from y=2
        new Pawn({ position: [4, 2], side: Side.WHITE }),
        new Pawn({ position: [4, 1], side: Side.BLACK }), // blocks 2-step
        new King({ position: [2, 5], side: Side.WHITE }),
        new Pawn({ position: [1, 6], side: Side.WHITE }), // ally king on diag excluded
        new Pawn({ position: [0, 5], side: Side.BLACK }), // 2-step promo from y=5
        new King({ position: [1, 7], side: Side.WHITE }),
        new Pawn({ position: [2, 6], side: Side.BLACK }), // promo-attack king + promo
        new Pawn({ position: [4, 6], side: Side.BLACK }),
        new Pawn({ position: [4, 7], side: Side.BLACK }), // ally blocks promo
      ]),
    },
    {
      name: 'en passant white captures black',
      board: makeBoardWithEp([
        new King({ position: [2, 7], side: Side.WHITE }),
        new King({ position: [2, 0], side: Side.BLACK }),
        epBlkPawn,
        whtPawn(1, 3),
        whtPawn(3, 3),
      ], epBlkPawn),
    },
    {
      name: 'en passant black captures white',
      board: makeBoardWithEp([
        new King({ position: [2, 7], side: Side.WHITE }),
        new King({ position: [2, 0], side: Side.BLACK }),
        epWhtPawn,
        blkPawn(0, 4),
        blkPawn(2, 4),
      ], epWhtPawn),
    },
    {
      name: 'non-8x5 4x6 board fallback',
      board: makeBoard([
        whtKing(1, 5),
        blkKing(1, 0),
        whtPawn(0, 3),
        blkPawn(1, 1),
        whtKnight(2, 3),
      ], 4, 6),
    },
    {
      name: 'passed pawn boundary columns and rows',
      board: makeBoard([
        whtPawn(0, 0),
        whtPawn(0, 4),
        blkPawn(2, 2),
        whtPawn(4, 3),
        blkPawn(4, 7),
        blkPawn(3, 3),
      ]),
    },
  ];

  // Deterministic pseudo-random 8x5 positions covering mixed densities and powers.
  let seed = 0xB25F00D1;
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const types = [PieceType.PAWN, PieceType.KNIGHT, PieceType.ROOK];
  for (let i = 0; i < 30; i++) {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    const place = (piece) => { squares[piece.y][piece.x] = piece; };
    const wx = Math.floor(rand() * 5);
    const wy = 5 + Math.floor(rand() * 3);
    const wk = new King({ position: [wx, wy], side: Side.WHITE, power: Math.floor(rand() * 4) - 1, canCastle: wx === 2 && wy === 7 && rand() < 0.5 });
    place(wk);
    const bx = Math.floor(rand() * 5);
    const by = Math.floor(rand() * 3);
    place(new King({ position: [bx, by], side: Side.BLACK, power: Math.floor(rand() * 4) - 1, canCastle: bx === 2 && by === 0 && rand() < 0.5 }));
    const count = 4 + Math.floor(rand() * 14);
    for (let k = 0; k < count; k++) {
      const x = Math.floor(rand() * 5);
      const y = Math.floor(rand() * 8);
      if (squares[y][x] !== null) {
        continue;
      }
      const side = rand() < 0.5 ? Side.WHITE : Side.BLACK;
      const type = types[Math.floor(rand() * types.length)];
      const power = Math.floor(rand() * 6) - 2;
      if (type === PieceType.PAWN) {
        place(new Pawn({ position: [x, y], side, power }));
      } else if (type === PieceType.KNIGHT) {
        place(new Knight({ position: [x, y], side, power }));
      } else {
        place(new Rook({ position: [x, y], side, power, canCastle: rand() < 0.5 }));
      }
    }
    scenarios.push({ name: `rand-${i}`, board: new Board({ squares }) });
  }

  scenarios.forEach(({ name, board }) => {
    [Side.WHITE, Side.BLACK].forEach((side) => {
      assert.deepEquals(
        sortActions(genActions(board, side)),
        sortActions(refAllActionsByComputeMoveType(board, side)),
        `${name} genActions(${side})`
      );
      assert.equals(
        evaluate(board, side),
        refFullEvaluate(board, side),
        `${name} evaluate(${side})`
      );
    });
  });
});

addTest('B19 pawn tactics: 2-step promo jump, tempo, zero-power economics, blocked penalty, and symmetry', () => {
  const makeStdBoard = (pieces, sideToMove = Side.WHITE) => {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    pieces.forEach((p) => { squares[p.y][p.x] = p; });
    return new Board({ squares, sideToMove });
  };

  // Starting board remains strictly 0.0.
  assert.equals(evaluate(new Board(), Side.WHITE), 0.0);
  assert.equals(evaluate(new Board(), Side.BLACK), 0.0);

  // 1. White pawn at (2, 2) with empty (2, 1) and (2, 0) has immediate 2-step promotion threat
  //    even with enemy pawns flanking at (1, 1) and (3, 1)!
  //    Own turn (WHITE): +4.0; off-tempo (BLACK): +1.5; diff = 2.5.
  const jumpImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(2, 2, 0), blkPawn(1, 1, 0), blkPawn(3, 1, 0)
  ], Side.WHITE);
  const jumpOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(2, 2, 0), blkPawn(1, 1, 0), blkPawn(3, 1, 0)
  ], Side.BLACK);
  const jumpDiff = evaluate(jumpImm, Side.WHITE) - evaluate(jumpOff, Side.WHITE);
  assert.equals(Math.abs(jumpDiff - 2.5) < 1e-9, true, `Expected 2-step promo diff 2.5, got ${jumpDiff}`);
  assert.equals(evaluate(jumpImm, Side.WHITE), -evaluate(jumpImm, Side.BLACK));

  // Blocking (2, 1) removes the 2-step promo bonus (diff own vs opp turn = 0).
  const jumpBlockedImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(2, 2, 0), blkRook(2, 1, 0)
  ], Side.WHITE);
  const jumpBlockedOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(2, 2, 0), blkRook(2, 1, 0)
  ], Side.BLACK);
  assert.equals(evaluate(jumpBlockedImm, Side.WHITE), evaluate(jumpBlockedOff, Side.WHITE));

  // 2. Black pawn at (2, 5) with empty (2, 6) and (2, 7) has 2-step promo threat.
  const blkJumpImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0), blkPawn(2, 5, 0)
  ], Side.BLACK);
  const blkJumpOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0), blkPawn(2, 5, 0)
  ], Side.WHITE);
  const blkJumpDiff = evaluate(blkJumpImm, Side.BLACK) - evaluate(blkJumpOff, Side.BLACK);
  assert.equals(Math.abs(blkJumpDiff - 2.5) < 1e-9, true, `Expected Black 2-step diff 2.5, got ${blkJumpDiff}`);

  // 3. Zero-power promotion economics: power=-1 gets extra +0.5 on promo reset vs power=0.
  const p0Imm = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(0, 1, 0)], Side.WHITE);
  const pNegImm = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(0, 1, -1)], Side.WHITE);
  const p0Off = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(0, 1, 0)], Side.BLACK);
  const pNegOff = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(0, 1, -1)], Side.BLACK);
  // (pNegImm - pNegOff) === (p0Imm - p0Off) === 2.5, AND pNeg's extra +0.5 is active on both turns.
  // Baseline power diff without B19: computeWinOdds(-1,0) - computeWinOdds(0,0) = -0.25.
  // With B19 +0.5 bonus on negative-power promo: (pNegImm - p0Imm) = +0.25!
  const negDelta = evaluate(pNegImm, Side.WHITE) - evaluate(p0Imm, Side.WHITE);
  assert.equals(Math.abs(negDelta - 0.25) < 1e-9, true, `Expected neg promo delta +0.25, got ${negDelta}`);
  assert.equals(evaluate(pNegOff, Side.WHITE) - evaluate(p0Off, Side.WHITE), negDelta);

  // 4. High-power promotion discount (power=3 vs power=0): discount = -0.5 * min(3-1, 3) = -1.0.
  //    Baseline power diff: computeWinOdds(3,0) - computeWinOdds(0,0) = 0.9375 - 0.5 = +0.4375.
  //    With B19 -1.0 discount: +0.4375 - 1.0 = -0.5625 -> truncated diff.
  const p3Imm = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(0, 1, 3)], Side.WHITE);
  const p3Delta = evaluate(p3Imm, Side.WHITE) - evaluate(p0Imm, Side.WHITE);
  assert.equals(Math.abs(p3Delta - (-0.562)) < 1e-3, true, `Expected p3 promo delta ~-0.562, got ${p3Delta}`);

  // 5. Blocked-pawn penalty (-0.3) when occupied straight ahead with no diagonal capture.
  const mutualBlock = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(0, 4, 0), blkPawn(0, 3, 0)], Side.WHITE);
  assert.equals(evaluate(mutualBlock, Side.WHITE), 0.0);
  const ownBlocked = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(0, 4, 0), whtPawn(0, 3, 0)], Side.WHITE);
  const ownFree = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(0, 4, 0), whtPawn(2, 3, 0)], Side.WHITE);
  const blockedDiff = evaluate(ownFree, Side.WHITE) - evaluate(ownBlocked, Side.WHITE);
  // whtPawn(2,3) vs whtPawn(0,3) adds +0.25 (x=2), unblocking whtPawn(0,4) removes -0.3,
  // and B134 restores the halved passed-pawn bonus on y=4 (+0.225) -> total diff = 0.775!
  assert.equals(Math.abs(blockedDiff - 0.775) < 1e-9, true, `Expected free-blocked diff 0.775, got ${blockedDiff}`);

  // 6. Blocked front square with diagonal PROMOTION_ATTACK vs enemy PAWN (odds=1.0).
  const promoAtkImm = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(0, 1, 0), blkRook(0, 0, 0), blkPawn(1, 0, 0)], Side.WHITE);
  const promoAtkOff = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(0, 1, 0), blkRook(0, 0, 0), blkPawn(1, 0, 0)], Side.BLACK);
  const promoAtkDiff = evaluate(promoAtkImm, Side.WHITE) - evaluate(promoAtkOff, Side.WHITE);
  assert.equals(Math.abs(promoAtkDiff - 2.5) < 1e-9, true, `Expected promo-attack vs pawn diff 2.5, got ${promoAtkDiff}`);
});

addTest('B31 evaluateStd8x5: bit-for-bit parity on Board and SearchBoard across LUT boundaries and 150 random positions', () => {
  // Exact null/undefined guard checks at entry.
  let threw = false;
  try { evaluate(null, Side.WHITE); } catch (e) { threw = true; }
  assert.equals(threw, true, 'evaluate(null, WHITE) must throw');
  threw = false;
  try { evaluate(undefined, Side.WHITE); } catch (e) { threw = true; }
  assert.equals(threw, true, 'evaluate(undefined, WHITE) must throw');
  threw = false;
  try { evaluate(new Board(), null); } catch (e) { threw = true; }
  assert.equals(threw, true, 'evaluate(board, null) must throw');
  threw = false;
  try { evaluate(new Board(), undefined); } catch (e) { threw = true; }
  assert.equals(threw, true, 'evaluate(board, undefined) must throw');

  const makeStdBoard = (pieces, sideToMove = Side.WHITE) => {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    pieces.forEach((p) => { squares[p.y][p.x] = p; });
    return new Board({ squares, sideToMove });
  };

  // Explicit LUT boundary tests: -18, -17, -16, -15, 0, +15, +16, +17, +18
  // including promotion attacks with |pawn.power - target.power| > 16.
  const boundaryPowers = [-18, -17, -16, -15, -1, 0, 1, 15, 16, 17, 18];
  boundaryPowers.forEach((p) => {
    const b = makeStdBoard([
      whtKing(4, 7, p),
      blkKing(4, 0, -p),
      whtRook(0, 5, p),
      blkKnight(1, 2, -p),
      whtPawn(2, 1, p),
      blkRook(2, 0, -p),
      blkRook(3, 0, -p),
      blkPawn(0, 6, -p),
      whtKnight(0, 7, p),
      whtRook(1, 7, p),
    ], p >= 0 ? Side.WHITE : Side.BLACK);
    const sb = fromBoard(b);
    [Side.WHITE, Side.BLACK].forEach((side) => {
      const ref = refFullEvaluate(b, side);
      const actualBoard = evaluate(b, side);
      const actualSearch = evaluate(sb, side);
      assert.equals(Object.is(actualBoard, ref), true, `boundary p=${p} Board(${side}): ${actualBoard} !== ${ref}`);
      assert.equals(Object.is(actualSearch, ref), true, `boundary p=${p} SearchBoard(${side}): ${actualSearch} !== ${ref}`);
    });
  });

  // 150 deterministic seeded randomized 8x5 boards (sparse endgames to crowded openings).
  let seed = 0xB31BEEF;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const types = [PieceType.PAWN, PieceType.KNIGHT, PieceType.ROOK];
  for (let i = 0; i < 150; i++) {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    const place = (piece) => { squares[piece.y][piece.x] = piece; };
    const wkx = Math.floor(rand() * 5);
    const wky = Math.floor(rand() * 8);
    let bkx = Math.floor(rand() * 5);
    let bky = Math.floor(rand() * 8);
    if (wkx === bkx && wky === bky) {
      bky = (bky + 1) % 8;
    }
    const wkp = Math.floor(rand() * 37) - 18;
    const bkp = Math.floor(rand() * 37) - 18;
    place(new King({ position: [wkx, wky], side: Side.WHITE, power: wkp, canCastle: wkx === 2 && wky === 7 }));
    place(new King({ position: [bkx, bky], side: Side.BLACK, power: bkp, canCastle: bkx === 2 && bky === 0 }));

    const extra = i < 30 ? Math.floor(rand() * 4) : 4 + Math.floor(rand() * 15);
    for (let k = 0; k < extra; k++) {
      const x = Math.floor(rand() * 5);
      const y = Math.floor(rand() * 8);
      if (squares[y][x] !== null) {
        continue;
      }
      const side = rand() < 0.5 ? Side.WHITE : Side.BLACK;
      const type = types[Math.floor(rand() * types.length)];
      const power = Math.floor(rand() * 37) - 18;
      if (type === PieceType.PAWN) {
        place(new Pawn({ position: [x, y], side, power }));
      } else if (type === PieceType.KNIGHT) {
        place(new Knight({ position: [x, y], side, power }));
      } else {
        place(new Rook({ position: [x, y], side, power, canCastle: rand() < 0.5 }));
      }
    }
    const sideToMove = rand() < 0.5 ? Side.WHITE : Side.BLACK;
    const b = new Board({ squares, sideToMove });
    const sb = fromBoard(b);
    [Side.WHITE, Side.BLACK].forEach((side) => {
      const ref = refFullEvaluate(b, side);
      const actualBoard = evaluate(b, side);
      const actualSearch = evaluate(sb, side);
      assert.equals(Object.is(actualBoard, ref), true, `rand-${i} Board(${side}): ${actualBoard} !== ${ref}`);
      assert.equals(Object.is(actualSearch, ref), true, `rand-${i} SearchBoard(${side}): ${actualSearch} !== ${ref}`);
    });
  }

  // Non-8x5 fallback sanity (1D board).
  const oneD = new Board({ squares: [whtPawn(0, 0, 0), blkRook(1, 0, 0)] });
  assert.equals(Object.is(evaluate(oneD, Side.WHITE), refFullEvaluate(oneD, Side.WHITE)), true);
});

addTest('B29 genPackedActions: exact unsorted order parity with genActions across scenarios and 150 random 8x5 boards', () => {
  const buf = new Int32Array(128);
  const unpackList = (board, side) => {
    const n = genPackedActions(board, side, buf);
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push(unpackAction(buf[i]));
    }
    return out;
  };
  const makeStdBoard = (pieces, sideToMove = Side.WHITE, enPassant = null) => {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    pieces.forEach((p) => { squares[p.y][p.x] = p; });
    return new Board({ squares, sideToMove, enPassant });
  };
  const epBlk = blkPawn(2, 3, 1);
  const epWht = whtPawn(1, 4, 0);
  const fixed = [
    new Board(),
    makeStdBoard([
      new Rook({ position: [0, 0], side: Side.BLACK, canCastle: true }),
      new King({ position: [2, 0], side: Side.BLACK, canCastle: true }),
      new Rook({ position: [4, 0], side: Side.BLACK, canCastle: true }),
      new Rook({ position: [0, 7], side: Side.WHITE, canCastle: true }),
      new King({ position: [2, 7], side: Side.WHITE, canCastle: true }),
      new Rook({ position: [4, 7], side: Side.WHITE, canCastle: true }),
    ]),
    makeStdBoard([
      whtKing(2, 7, 0), blkKing(2, 0, 0), epBlk, whtPawn(1, 3, 0), whtPawn(3, 3, 0)
    ], Side.WHITE, epBlk),
    makeStdBoard([
      whtKing(2, 7, 0), blkKing(2, 0, 0), epWht, blkPawn(0, 4, 0), blkPawn(2, 4, 0)
    ], Side.BLACK, epWht),
    makeStdBoard([
      whtKing(4, 7, 0), blkKing(0, 0, 0), whtPawn(1, 1, 0), whtPawn(3, 2, 0),
      blkRook(2, 0, 0), blkPawn(0, 5, 0), blkPawn(3, 6, 0), blkKnight(2, 4, 0),
      whtKnight(2, 3, 1), whtRook(0, 3, 0), blkPawn(2, 3, 0)
    ], Side.WHITE)
  ];

  fixed.forEach((b, idx) => {
    const sb = fromBoard(b);
    [Side.WHITE, Side.BLACK].forEach((side) => {
      const expected = genActions(b, side);
      assert.deepEquals(unpackList(b, side), expected, `fixed-${idx} Board(${side})`);
      assert.deepEquals(unpackList(sb, side), expected, `fixed-${idx} SearchBoard(${side})`);
    });
  });

  let seed = 0xB29C0DE;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const types = [PieceType.PAWN, PieceType.KNIGHT, PieceType.ROOK];
  for (let i = 0; i < 150; i++) {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    const place = (piece) => { squares[piece.y][piece.x] = piece; };
    const wkx = Math.floor(rand() * 5);
    const wky = Math.floor(rand() * 8);
    let bkx = Math.floor(rand() * 5);
    let bky = Math.floor(rand() * 8);
    if (wkx === bkx && wky === bky) {
      bky = (bky + 1) % 8;
    }
    place(new King({ position: [wkx, wky], side: Side.WHITE, power: Math.floor(rand() * 5) - 2, canCastle: wkx === 2 && wky === 7 }));
    place(new King({ position: [bkx, bky], side: Side.BLACK, power: Math.floor(rand() * 5) - 2, canCastle: bkx === 2 && bky === 0 }));
    const extra = 3 + Math.floor(rand() * 14);
    for (let k = 0; k < extra; k++) {
      const x = Math.floor(rand() * 5);
      const y = Math.floor(rand() * 8);
      if (squares[y][x] !== null) {
        continue;
      }
      const side = rand() < 0.5 ? Side.WHITE : Side.BLACK;
      const type = types[Math.floor(rand() * types.length)];
      const power = Math.floor(rand() * 5) - 2;
      if (type === PieceType.PAWN) {
        place(new Pawn({ position: [x, y], side, power }));
      } else if (type === PieceType.KNIGHT) {
        place(new Knight({ position: [x, y], side, power }));
      } else {
        place(new Rook({ position: [x, y], side, power, canCastle: (y === 7 && side === Side.WHITE) || (y === 0 && side === Side.BLACK) }));
      }
    }
    const b = new Board({ squares, sideToMove: rand() < 0.5 ? Side.WHITE : Side.BLACK });
    const sb = fromBoard(b);
    [Side.WHITE, Side.BLACK].forEach((side) => {
      const expected = genActions(b, side);
      assert.deepEquals(unpackList(b, side), expected, `rand-${i} Board(${side})`);
      assert.deepEquals(unpackList(sb, side), expected, `rand-${i} SearchBoard(${side})`);
    });
  }
});

addTest('genActions and genPackedActions emit PROMOTION for pawn sacrificing non-King ally on promotion rank', () => {
  const buf = new Int32Array(128);
  const unpackList = (board, side) => {
    const n = genPackedActions(board, side, buf);
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push(unpackAction(buf[i]));
    }
    return out;
  };
  const makeStdBoard = (pieces, sideToMove) => {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    pieces.forEach((p) => { squares[p.y][p.x] = p; });
    return new Board({ squares, sideToMove });
  };

  // White pawn at (1,1) with ally Rook at (0,0) and ally King at (2,0)
  const wBoard = makeStdBoard([
    whtPawn(1, 1, 2),
    whtRook(0, 0, 1),
    whtKing(2, 0, 0),
    blkKing(4, 0, 0)
  ], Side.WHITE);
  const wSb = fromBoard(wBoard);
  for (const b of [wBoard, wSb]) {
    const acts = genActions(b, Side.WHITE);
    const packed = unpackList(b, Side.WHITE);
    assert.deepEquals(packed, acts);
    const promoSac = acts.find((a) => a.src[0] === 1 && a.src[1] === 1 && a.dst[0] === 0 && a.dst[1] === 0);
    assert.notNull(promoSac);
    assert.equals(promoSac.type, MoveType.PROMOTION);
    const ontoKing = acts.find((a) => a.src[0] === 1 && a.src[1] === 1 && a.dst[0] === 2 && a.dst[1] === 0);
    assert.equals(ontoKing, undefined);
  }

  // Black pawn at (1,6) with ally Knight at (0,7) and ally King at (2,7)
  const bBoard = makeStdBoard([
    blkPawn(1, 6, -2),
    blkKnight(0, 7, 1),
    blkKing(2, 7, 0),
    whtKing(4, 7, 0)
  ], Side.BLACK);
  const bSb = fromBoard(bBoard);
  for (const b of [bBoard, bSb]) {
    const acts = genActions(b, Side.BLACK);
    const packed = unpackList(b, Side.BLACK);
    assert.deepEquals(packed, acts);
    const promoSac = acts.find((a) => a.src[0] === 1 && a.src[1] === 6 && a.dst[0] === 0 && a.dst[1] === 7);
    assert.notNull(promoSac);
    assert.equals(promoSac.type, MoveType.PROMOTION);
    const ontoKing = acts.find((a) => a.src[0] === 1 && a.src[1] === 6 && a.dst[0] === 2 && a.dst[1] === 7);
    assert.equals(ontoKing, undefined);
  }
});

addTest('B35: evaluateMutable and MutableSearchBoard _codes/_powers maintain exact Object.is parity', () => {
  const mb = new MutableSearchBoard();
  const assertCodesMatchRows = (label) => {
    const rows = mb.getRows();
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 5; x++) {
        const sq = y * 5 + x;
        const p = rows[y][x];
        if (p === null) {
          assert.equals(mb._codes[sq], 0, `${label}: empty code mismatch at (${x},${y})`);
          assert.equals(mb._powers[sq], 0, `${label}: empty power mismatch at (${x},${y})`);
        } else {
          const expectedType = p.type === PieceType.PAWN ? 1 : (p.type === PieceType.KNIGHT ? 2 : (p.type === PieceType.ROOK ? 3 : 4));
          const expectedCode = p.side === Side.BLACK ? (expectedType | 8) : expectedType;
          assert.equals(mb._codes[sq], expectedCode, `${label}: code mismatch at (${x},${y})`);
          assert.equals(mb._powers[sq], p.power, `${label}: power mismatch at (${x},${y})`);
        }
      }
    }
  };

  // Verify winOddsFast parity across [-20, 20] (covers ±16 LUT boundary & fallback)
  for (let d = -20; d <= 20; d++) {
    assert.equals(Object.is(winOddsFast(d, 0), computeWinOdds(d, 0)), true);
  }
  for (let a = -6; a <= 6; a++) {
    for (let d = -6; d <= 6; d++) {
      assert.equals(Object.is(winOddsFast(a, d), computeWinOdds(a, d)), true);
    }
  }

  // Random boards (200 boards x 2 sides = 400 evals)
  let seed = 0xB3501234;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  const makePiece = (t, s, x, y, p) => {
    const opts = { position: [x, y], side: s, power: p, canCastle: false };
    return t === 0 ? new Pawn(opts) : (t === 1 ? new Knight(opts) : (t === 2 ? new Rook(opts) : new King(opts)));
  };
  for (let i = 0; i < 200; i++) {
    const squares = Array.from({ length: 8 }, () => [null, null, null, null, null]);
    const kwx = Math.floor(rng() * 5), kwy = Math.floor(rng() * 8);
    squares[kwy][kwx] = makePiece(3, Side.WHITE, kwx, kwy, Math.floor(rng() * 7) - 3);
    let kbx, kby;
    do {
      kbx = Math.floor(rng() * 5);
      kby = Math.floor(rng() * 8);
    } while (kbx === kwx && kby === kwy);
    squares[kby][kbx] = makePiece(3, Side.BLACK, kbx, kby, Math.floor(rng() * 7) - 3);
    const extra = Math.floor(rng() * 16);
    for (let k = 0; k < extra; k++) {
      const x = Math.floor(rng() * 5), y = Math.floor(rng() * 8);
      if (squares[y][x] !== null) continue;
      squares[y][x] = makePiece(Math.floor(rng() * 3), rng() < 0.5 ? Side.WHITE : Side.BLACK, x, y, Math.floor(rng() * 9) - 3);
    }
    const stm = rng() < 0.5 ? Side.WHITE : Side.BLACK;
    const b = new Board({ squares, sideToMove: stm });
    assert.equals(mb.loadFromBoard(b), true);
    assertCodesMatchRows(`rand-${i}`);
    for (const side of [Side.WHITE, Side.BLACK]) {
      const expectedFloat = evaluate(b, side);
      const expectedHm = refExactHalfMillisEvaluate(b, side);
      const actualMut = evaluateMutable(mb, side);
      const actualViaEval = evaluate(mb, side);
      assert.equals(Object.is(actualMut, expectedHm), true, `rand-${i}-${side}: mut=${actualMut} expectedHm=${expectedHm}`);
      assert.equals(Object.is(actualViaEval, actualMut), true, `rand-${i}-${side}: viaEval=${actualViaEval} mut=${actualMut}`);
      assert.equals(Math.abs(actualMut - expectedFloat) <= 0.002, true, `rand-${i}-${side}: mut=${actualMut} float=${expectedFloat}`);
    }
  }

  // Exercise make/unmake sync across quiet, attack (win/lose), castle, sacrifice, en passant, promotion, promo-attack
  const start = new Board();
  assert.equals(mb.loadFromBoard(start), true);
  mb.makeQuietMove(0, 6, 0, 4);
  assertCodesMatchRows('quiet-make');
  mb.unmakeQuietMove();
  assertCodesMatchRows('quiet-unmake');

  const castleBoard = new Board({
    squares: [
      [blkKing(2, 0), null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [whtRook(0, 7), null, whtKing(2, 7), null, whtRook(4, 7)]
    ],
    sideToMove: Side.WHITE
  });
  assert.equals(mb.loadFromBoard(castleBoard), true);
  mb.makeMoveCoords(2, 7, 0, 7, MOVE_TYPE_CODE.CASTLE);
  assertCodesMatchRows('castle-make');
  mb.unmakeMove();
  assertCodesMatchRows('castle-unmake');

  const tacBoard = new Board({
    squares: [
      [blkKing(2, 0), null, null, null, null],
      [null, blkPawn(1, 1, 1), null, null, null],
      [whtPawn(0, 2, -1), null, whtPawn(2, 2, 1), null, null],
      [null, whtRook(1, 3, 0), null, blkRook(3, 3, 1), null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, whtKing(2, 7), null, null]
    ],
    sideToMove: Side.WHITE
  });
  assert.equals(mb.loadFromBoard(tacBoard), true);
  mb.makeAttackMove(1, 3, 3, 3, true);
  assertCodesMatchRows('atk-win-make');
  mb.unmakeAttackMove();
  assertCodesMatchRows('atk-win-unmake');

  mb.makeAttackMove(1, 3, 3, 3, false);
  assertCodesMatchRows('atk-lose-make');
  mb.unmakeAttackMove();
  assertCodesMatchRows('atk-lose-unmake');

  // Sacrifice onto ally KING triggers _makeSacrifice early-exit (moveTypeCode = -1)
  assert.equals(mb.loadFromBoard(castleBoard), true);
  mb.makeMoveCoords(0, 7, 2, 7, MOVE_TYPE_CODE.SACRIFICE);
  assert.equals(mb._undoStack[mb._ply - 1].moveTypeCode, -1);
  assertCodesMatchRows('sac-king-skip');
  mb.unmakeMove();
  assertCodesMatchRows('sac-king-unmake-skip');

  assert.equals(mb.loadFromBoard(tacBoard), true);
  mb.makeMoveCoords(2, 2, 1, 3, MOVE_TYPE_CODE.SACRIFICE);
  assertCodesMatchRows('sac-make');
  mb.unmakeMove();
  assertCodesMatchRows('sac-unmake');

  // Out-of-range/fractional synthetic powers fall back cleanly (loadFromBoard returns false)
  const badPowBoard = new Board({
    squares: [
      [blkKing(2, 0), null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, whtKing(2, 7, 150), null, null]
    ],
    sideToMove: Side.WHITE
  });
  assert.equals(mb.loadFromBoard(badPowBoard), false);

  const promoBoard = new Board({
    squares: [
      [null, blkKnight(1, 0, 1), blkKing(2, 0), null, null],
      [whtPawn(0, 1, 2), null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, whtKing(2, 7), null, null]
    ],
    sideToMove: Side.WHITE
  });
  assert.equals(mb.loadFromBoard(promoBoard), true);
  mb.makeMoveCoords(0, 1, 0, 0, MOVE_TYPE_CODE.PROMOTION, EngineOutcome.NONE, PieceType.ROOK);
  assertCodesMatchRows('promo-make');
  const promoAfterBoard = promoBoard.makeMove([0, 1], [0, 0]).setPromotion(PieceType.ROOK);
  assert.equals(Object.is(evaluateMutable(mb, Side.WHITE), refExactHalfMillisEvaluate(promoAfterBoard, Side.WHITE)), true);
  assert.equals(Math.abs(evaluateMutable(mb, Side.WHITE) - evaluate(promoAfterBoard, Side.WHITE)) <= 0.002, true);
  mb.unmakeMove();
  assertCodesMatchRows('promo-unmake');

  mb.makeMoveCoords(0, 1, 1, 0, MOVE_TYPE_CODE.PROMOTION_ATTACK, EngineOutcome.ALWAYS_WIN, PieceType.KNIGHT);
  assertCodesMatchRows('promo-atk-win-make');
  mb.unmakeMove();
  assertCodesMatchRows('promo-atk-win-unmake');

  mb.makeMoveCoords(0, 1, 1, 0, MOVE_TYPE_CODE.PROMOTION_ATTACK, EngineOutcome.ALWAYS_LOSE, PieceType.KNIGHT);
  assertCodesMatchRows('promo-atk-lose-make');
  mb.unmakeMove();
  assertCodesMatchRows('promo-atk-lose-unmake');

  const epStart = new Board({
    squares: [
      [null, null, blkKing(2, 0), null, null],
      [null, blkPawn(1, 1, 0), null, null, null],
      [null, null, null, null, null],
      [whtPawn(0, 3, 0), null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, whtKing(2, 7), null, null]
    ],
    sideToMove: Side.BLACK
  });
  const epReady = epStart.makeMove([1, 1], [1, 3]);
  assert.equals(mb.loadFromBoard(epReady), true);
  mb.makeMoveCoords(0, 3, 1, 2, MOVE_TYPE_CODE.EN_PASSANT_ATTACK, EngineOutcome.ALWAYS_WIN);
  assertCodesMatchRows('ep-win-make');
  mb.unmakeMove();
  assertCodesMatchRows('ep-win-unmake');
  mb.makeMoveCoords(0, 3, 1, 2, MOVE_TYPE_CODE.EN_PASSANT_ATTACK, EngineOutcome.ALWAYS_LOSE);
  assertCodesMatchRows('ep-lose-make');
  mb.unmakeMove();
  assertCodesMatchRows('ep-lose-unmake');
});

addTest('B41: genPackedActionsMutable matches genPackedActionsStd8x5 in exact order and _fastMode matches full MutableSearchBoard', () => {
  const mb = new MutableSearchBoard();
  const mbFast = new MutableSearchBoard();
  mbFast._fastMode = true;
  const bufMut = new Int32Array(128);
  const bufStd = new Int32Array(128);
  const makePiece = (t, s, x, y, p, cc = false) =>
    t === 0 ? new Pawn({ position: [x, y], side: s, power: p })
      : t === 1 ? new Knight({ position: [x, y], side: s, power: p })
        : t === 2 ? new Rook({ position: [x, y], side: s, power: p, canCastle: cc })
          : new King({ position: [x, y], side: s, power: p, canCastle: cc });

  const assertCastlesAndMoves = (b, label) => {
    const sb = fromBoard(b);
    assert.equals(mb.loadFromBoard(b), true, label);
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 5; x++) {
        const sq = y * 5 + x;
        const p = mb._rows[y][x];
        assert.equals(mb._castles[sq], p && p.canCastle ? 1 : 0, `${label}: _castles mismatch at (${x},${y})`);
      }
    }
    for (const side of [Side.WHITE, Side.BLACK]) {
      const nMut = genPackedActionsMutable(mb, side, bufMut);
      const nStd = genPackedActions(sb, side, bufStd);
      assert.equals(nMut, nStd, `${label} (${side}): count ${nMut} !== ${nStd}`);
      for (let i = 0; i < nMut; i++) {
        assert.equals(bufMut[i], bufStd[i], `${label} (${side}) idx=${i}: ${bufMut[i]} !== ${bufStd[i]}`);
      }
    }
  };

  // Fixed edge cases: start, castling permutations, en passant, promotions
  assertCastlesAndMoves(new Board(), 'start');
  assertCastlesAndMoves(new Board({
    squares: [
      [blkRook(0, 0), null, blkKing(2, 0), null, blkRook(4, 0)],
      ...Array.from({ length: 6 }, () => [null, null, null, null, null]),
      [whtRook(0, 7), null, whtKing(2, 7), null, whtRook(4, 7)]
    ],
    sideToMove: Side.WHITE
  }), 'castling');
  // 200 random boards
  let seed = 0xB41F00D;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let i = 0; i < 200; i++) {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    const wkx = (rng() * 5) | 0, wky = (rng() * 8) | 0;
    let bkx, bky;
    do { bkx = (rng() * 5) | 0; bky = (rng() * 8) | 0; } while (bkx === wkx && bky === wky);
    squares[wky][wkx] = makePiece(3, Side.WHITE, wkx, wky, ((rng() * 7) | 0) - 3, rng() < 0.5);
    squares[bky][bkx] = makePiece(3, Side.BLACK, bkx, bky, ((rng() * 7) | 0) - 3, rng() < 0.5);
    const extra = (rng() * 18) | 0;
    for (let k = 0; k < extra; k++) {
      const x = (rng() * 5) | 0, y = (rng() * 8) | 0;
      if (squares[y][x] !== null) continue;
      const t = (rng() * 3) | 0;
      const s = rng() < 0.5 ? Side.WHITE : Side.BLACK;
      squares[y][x] = makePiece(t, s, x, y, ((rng() * 9) | 0) - 3, t === 2 && rng() < 0.5);
    }
    const b = new Board({ squares, sideToMove: rng() < 0.5 ? Side.WHITE : Side.BLACK });
    assertCastlesAndMoves(b, `rand-${i}`);
  }

  // Exercise _fastMode parity vs non-fast MutableSearchBoard on a rich tactical sequence (make + unmake)
  const tac = new Board({
    squares: [
      [makePiece(2, Side.BLACK, 0, 0, 0, true), null, makePiece(3, Side.BLACK, 2, 0, 0, true), null, makePiece(2, Side.BLACK, 4, 0, 0, true)],
      [null, blkPawn(1, 1, 1), null, whtPawn(3, 1, 0), null],
      [null, null, null, null, null],
      [whtPawn(0, 3, 0), null, blkPawn(2, 3, 0), null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [makePiece(2, Side.WHITE, 0, 7, 0, true), null, makePiece(3, Side.WHITE, 2, 7, 0, true), null, makePiece(2, Side.WHITE, 4, 7, 0, true)]
    ],
    sideToMove: Side.WHITE
  });
  const assertFastMatchesSlow = (label) => {
    assert.equals(mbFast._h1, mb._h1, `${label}: _h1`);
    assert.equals(mbFast._h2, mb._h2, `${label}: _h2`);
    assert.equals(mbFast.gameStatus, mb.gameStatus, `${label}: gameStatus`);
    assert.equals(mbFast.sideToMove, mb.sideToMove, `${label}: sideToMove`);
    assert.equals(mbFast.halfMoveClock, mb.halfMoveClock, `${label}: halfMoveClock`);
    assert.equals(evaluateMutable(mbFast, Side.WHITE), evaluateMutable(mb, Side.WHITE), `${label}: evalW`);
    for (let sq = 0; sq < 40; sq++) {
      assert.equals(mbFast._codes[sq], mb._codes[sq], `${label}: code[${sq}]`);
      assert.equals(mbFast._powers[sq], mb._powers[sq], `${label}: power[${sq}]`);
      assert.equals(mbFast._castles[sq], mb._castles[sq], `${label}: castle[${sq}]`);
    }
  };
  mb.loadFromBoard(tac);
  mbFast.loadFromBoard(tac);
  // Castle make/unmake
  mb.makeMoveCoords(2, 7, 0, 7, MOVE_TYPE_CODE.CASTLE);
  mbFast.makeMoveCoords(2, 7, 0, 7, MOVE_TYPE_CODE.CASTLE);
  assertFastMatchesSlow('castle-make');
  mb.unmakeMove(); mbFast.unmakeMove();
  assertFastMatchesSlow('castle-unmake');
  // Quiet double-step pawn (sets enPassant) + unmake
  mb.makeQuietMove(0, 3, 0, 2); mbFast.makeQuietMove(0, 3, 0, 2);
  assertFastMatchesSlow('quiet-make');
  mb.makeMoveCoords(1, 1, 1, 3, MOVE_TYPE_CODE.MOVE); mbFast.makeMoveCoords(1, 1, 1, 3, MOVE_TYPE_CODE.MOVE);
  assertFastMatchesSlow('dbl-ep-make');
  mb.unmakeMove(); mbFast.unmakeMove();
  mb.unmakeQuietMove(); mbFast.unmakeQuietMove();
  assertFastMatchesSlow('dbl-ep-unmake');
  // Promotion onto Rook (restores castle flag on unmake!)
  mb.makeMoveCoords(3, 1, 4, 0, MOVE_TYPE_CODE.PROMOTION_ATTACK, EngineOutcome.ALWAYS_WIN, PieceType.ROOK);
  mbFast.makeMoveCoords(3, 1, 4, 0, MOVE_TYPE_CODE.PROMOTION_ATTACK, EngineOutcome.ALWAYS_WIN, PieceType.ROOK);
  assertFastMatchesSlow('promo-atk-win-make');
  mb.unmakeMove(); mbFast.unmakeMove();
  assertFastMatchesSlow('promo-atk-win-unmake');
  // Promotion attack lose
  mb.makeMoveCoords(3, 1, 4, 0, MOVE_TYPE_CODE.PROMOTION_ATTACK, EngineOutcome.ALWAYS_LOSE, null);
  mbFast.makeMoveCoords(3, 1, 4, 0, MOVE_TYPE_CODE.PROMOTION_ATTACK, EngineOutcome.ALWAYS_LOSE, null);
  assertFastMatchesSlow('promo-atk-lose-make');
  mb.unmakeMove(); mbFast.unmakeMove();
  assertFastMatchesSlow('promo-atk-lose-unmake');
  // Attack win/lose
  mb.makeMoveCoords(0, 3, 1, 1, MOVE_TYPE_CODE.ATTACK, EngineOutcome.ALWAYS_WIN);
  mbFast.makeMoveCoords(0, 3, 1, 1, MOVE_TYPE_CODE.ATTACK, EngineOutcome.ALWAYS_WIN);
  assertFastMatchesSlow('atk-win-make');
  mb.unmakeMove(); mbFast.unmakeMove();
  mb.makeMoveCoords(0, 3, 1, 1, MOVE_TYPE_CODE.ATTACK, EngineOutcome.ALWAYS_LOSE);
  mbFast.makeMoveCoords(0, 3, 1, 1, MOVE_TYPE_CODE.ATTACK, EngineOutcome.ALWAYS_LOSE);
  assertFastMatchesSlow('atk-lose-make');
  mb.unmakeMove(); mbFast.unmakeMove();
  assertFastMatchesSlow('atk-lose-unmake');
  // En passant win/lose
  const epReady = new Board({
    squares: [
      [null, null, blkKing(2, 0), null, null],
      [null, blkPawn(1, 1, 0), null, null, null],
      [null, null, null, null, null],
      [whtPawn(0, 3, 0), null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, null, null, null],
      [null, null, whtKing(2, 7), null, null]
    ],
    sideToMove: Side.BLACK
  }).makeMove([1, 1], [1, 3]);
  mb.loadFromBoard(epReady); mbFast.loadFromBoard(epReady);
  mb.makeMoveCoords(0, 3, 1, 2, MOVE_TYPE_CODE.EN_PASSANT_ATTACK, EngineOutcome.ALWAYS_WIN);
  mbFast.makeMoveCoords(0, 3, 1, 2, MOVE_TYPE_CODE.EN_PASSANT_ATTACK, EngineOutcome.ALWAYS_WIN);
  assertFastMatchesSlow('ep-win-make');
  mb.unmakeMove(); mbFast.unmakeMove();
  mb.makeMoveCoords(0, 3, 1, 2, MOVE_TYPE_CODE.EN_PASSANT_ATTACK, EngineOutcome.ALWAYS_LOSE);
  mbFast.makeMoveCoords(0, 3, 1, 2, MOVE_TYPE_CODE.EN_PASSANT_ATTACK, EngineOutcome.ALWAYS_LOSE);
  assertFastMatchesSlow('ep-lose-make');
  mb.unmakeMove(); mbFast.unmakeMove();
  assertFastMatchesSlow('ep-lose-unmake');
});

// Exact half-millis reference matching B68 mathematical formula (no float accumulation drift).
const refExactHalfMillisEvaluate = (board, side) => {
  const rows = board.getRows();
  const wMax = [-1, -1, -1, -1, -1];
  const bMin = [8, 8, 8, 8, 8];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 5; x++) {
      const p = rows[y][x];
      if (p && p.type === PieceType.PAWN) {
        if (p.side === Side.WHITE) {
          if (y > wMax[x]) wMax[x] = y;
        } else if (y < bMin[x]) {
          bMin[x] = y;
        }
      }
    }
  }
  const knightDirs = [[0, 1], [0, -1], [1, -1], [1, 0], [1, 1], [-1, -1], [-1, 0], [-1, 1]];
  const rookDirs = [[0, -1], [0, 1], [1, 0], [-1, 0]];
  let totalHm = 0;
  let wPromoThreats = 0;
  let bPromoThreats = 0;
  let majorMinorCount = 0;
  let wKingEgHm = 0;
  let bKingEgHm = 0;
  let wKingMgHm = 0;
  let bKingMgHm = 0;
  let wKingSq = -1;
  let bKingSq = -1;
  let wKingPow = 0;
  let bKingPow = 0;
  let wKingAtk = 0;
  let bKingAtk = 0;

  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 5; x++) {
      const p = rows[y][x];
      if (!p) continue;
      const isW = p.side === Side.WHITE;
      const power = p.power;
      const odds = computeWinOdds(power, 0);
      const horiz = x === 2 ? 0.25 : ((x === 1 || x === 3) ? 0.1 : 0);
      let phm;

      if (p.type === PieceType.KING) {
        const m = ((1 + odds) * 1000) | 0;
        phm = 368 * m;
        if (isW) { wKingSq = y * 5 + x; wKingPow = power; wKingEgHm += refKingEgHm(true, x, y); wKingMgHm += refKingMgHm(true, y); }
        else { bKingSq = y * 5 + x; bKingPow = power; bKingEgHm += refKingEgHm(false, x, y); bKingMgHm += refKingMgHm(false, y); }
      } else if (p.type === PieceType.ROOK) {
        majorMinorCount++;
        let actionsCount = 0;
        let usefulAttackCount = 0;
        for (const [dx, dy] of rookDirs) {
          let nx = x + dx;
          let ny = y + dy;
          while (ny >= 0 && ny < 8 && nx >= 0 && nx < 5) {
            const t = rows[ny][nx];
            if (!t) {
              actionsCount++;
            } else {
              if (t.side !== p.side) {
                actionsCount++;
                if (t.type === PieceType.KING) {
                  usefulAttackCount += 4;
                } else if (t.type === PieceType.ROOK && t.power < power) {
                  usefulAttackCount += (power - t.power) * 2;
                } else if (t.type === PieceType.KNIGHT && t.power < power) {
                  usefulAttackCount += power - t.power;
                }
              } else if (t.type !== PieceType.KING) {
                actionsCount++;
              }
              break;
            }
            nx += dx;
            ny += dy;
          }
        }
        const xy = horiz + (isW
          ? (y === 0 ? 0.25 : (y === 1 ? 0.5 : 0))
          : (y === 7 ? 0.25 : (y === 6 ? 0.5 : 0)));
        const posMult = ((actionsCount + usefulAttackCount) / 20.0) / 2.0 + xy;
        const m = ((1 + odds + posMult) * 1000) | 0;
        phm = 10 * m;
      } else if (p.type === PieceType.KNIGHT) {
        majorMinorCount++;
        let moveCount = 0;
        let usefulAttackCount = 0;
        for (const [dx, dy] of knightDirs) {
          const mx = x + dx;
          const my = y + dy;
          if (my < 0 || my >= 8 || mx < 0 || mx >= 5) continue;
          if (!rows[my][mx]) {
            moveCount++;
            continue;
          }
          const jx = mx + dx;
          const jy = my + dy;
          if (jy < 0 || jy >= 8 || jx < 0 || jx >= 5) continue;
          const t = rows[jy][jx];
          if (!t) {
            moveCount++;
          } else if (t.side !== p.side) {
            moveCount++;
            if (t.type === PieceType.ROOK) {
              usefulAttackCount += 2 + Math.max(0, power - t.power) * 3;
            } else if (t.type === PieceType.KING) {
              usefulAttackCount += 4;
            } else if (t.type === PieceType.KNIGHT && t.power < power) {
              usefulAttackCount += (power - t.power) * 2;
            } else if (t.type === PieceType.PAWN && t.power < power) {
              usefulAttackCount += power - t.power;
            }
          } else if (t.type !== PieceType.KING) {
            moveCount++;
          }
        }
        const xy = horiz + (isW
          ? (y === 0 ? 0.1 : ((y === 1 || y === 3) ? 0.33 : (y === 2 ? 0.5 : 0)))
          : (y === 7 ? 0.1 : ((y === 6 || y === 4) ? 0.33 : (y === 5 ? 0.5 : 0))));
        const posMult = xy + ((moveCount + usefulAttackCount) / 20.0) / 2.0;
        const m = ((1 + odds + posMult) * 1000) | 0;
        phm = 5 * m;
      } else {
        const xy = horiz + (isW
          ? (y === 5 ? 0.1 : (y === 4 ? 0.2 : (y === 3 ? 0.25 : (y === 2 ? 0.33 : (y === 1 ? 0.5 : 0)))))
          : (y === 2 ? 0.1 : (y === 3 ? 0.2 : (y === 4 ? 0.25 : (y === 5 ? 0.33 : (y === 6 ? 0.5 : 0))))));
        let passed = false;
        if (isW) {
          if (y > 0) {
            passed = bMin[x] >= y && (x === 0 || bMin[x - 1] >= y) && (x === 4 || bMin[x + 1] >= y);
          }
        } else if (y < 7) {
          passed = wMax[x] <= y && (x === 0 || wMax[x - 1] <= y) && (x === 4 || wMax[x + 1] <= y);
        }
        let tb = 0;
        const promoY = isW ? 0 : 7;
        if (y !== promoY) {
          const dirY = isW ? -1 : 1;
          const frontY = y + dirY;
          const fp = rows[frontY][x];
          const oneStepY = isW ? 1 : 6;
          const twoStepY = isW ? 2 : 5;
          if (y === oneStepY || y === twoStepY || fp) {
            const basePromo = p.side === board.sideToMove ? 4.0 : 1.5;
            let canPromoQuiet = false;
            let bestPromoAttackOdds = 0;
            let bestAllyKnightBonus = 0;
            if (y === oneStepY) {
              if (!fp) {
                canPromoQuiet = true;
              } else {
                for (const dx of [-1, 1]) {
                  const nx = x + dx;
                  if (nx < 0 || nx >= 5) continue;
                  const t = rows[frontY][nx];
                  if (t) {
                    if (t.side === p.side) {
                      if (t.type === PieceType.PAWN) {
                        canPromoQuiet = true;
                      } else if (t.type === PieceType.KNIGHT && t.power < 2) {
                        const baseKnightPromo = p.side === board.sideToMove ? 1.5 : 0.5;
                        const kb = t.power <= 0 ? baseKnightPromo : baseKnightPromo * 0.5;
                        if (kb > bestAllyKnightBonus) bestAllyKnightBonus = kb;
                      }
                    } else {
                      const o = t.type === PieceType.PAWN
                        ? 1.0
                        : computeWinOdds(t.type === PieceType.KING ? 0 : power, t.power);
                      if (o > bestPromoAttackOdds) bestPromoAttackOdds = o;
                    }
                  }
                }
              }
            } else if (y === twoStepY && !fp && !rows[promoY][x]) {
              canPromoQuiet = true;
            }
            if (canPromoQuiet) {
              if (isW) wPromoThreats++;
              else bPromoThreats++;
              if (power < 0) {
                tb = basePromo + 0.5;
              } else if (power >= 2) {
                tb = basePromo - Math.min(power - 1, 3) * 0.5;
                if (tb < 0.5) tb = 0.5;
              } else {
                tb = basePromo;
              }
            } else {
              if (bestPromoAttackOdds > 0) {
                tb = basePromo * bestPromoAttackOdds;
                if (power < 0) tb += 0.5 * bestPromoAttackOdds;
              }
              if (bestAllyKnightBonus > tb) {
                tb = bestAllyKnightBonus;
              }
            }
            if (fp) {
              const hasDiagEnemy =
                (x > 0 && rows[frontY][x - 1] && rows[frontY][x - 1].side !== p.side) ||
                (x < 4 && rows[frontY][x + 1] && rows[frontY][x + 1].side !== p.side);
              if (!hasDiagEnemy) tb += -0.3;
            }
          }
        }
        const rawPassed = passed ? refPassedPawnBonus(p) : 0;
        const posMult = xy + (tb === -0.3 ? rawPassed * 0.5 : rawPassed) + tb;
        const m = ((1 + odds + posMult) * 1000) | 0;
        phm = 2 * m;
      }
      totalHm += isW ? phm : -phm;
    }
  }
  const stmBlack = board.sideToMove === Side.BLACK;
  if (wPromoThreats >= 2) {
    totalHm += stmBlack ? 4000 : 2000;
  }
  if (bPromoThreats >= 2) {
    totalHm -= stmBlack ? 2000 : 4000;
  }
  if (majorMinorCount <= 2) {
    totalHm += wKingEgHm - bKingEgHm;
  } else {
    totalHm += wKingMgHm - bKingMgHm;
  }
  totalHm += refKingBatteryHm(board, stmBlack);
  totalHm += refTradeDownHm(board, majorMinorCount);
  const hm = side === Side.BLACK ? -totalHm : totalHm;
  return ((hm < 0 ? hm + 1 : hm) >> 1) / 1000;
};

addTest('B68: fused Int32 half-millis evaluateMutable parity across 2,600+ fuzz boards, extreme powers, high mobility, and zero overflow', () => {
  const mb = new MutableSearchBoard();
  const makePiece = (t, s, x, y, p, cc = false) =>
    t === 0 ? new Pawn({ position: [x, y], side: s, power: p })
      : t === 1 ? new Knight({ position: [x, y], side: s, power: p })
        : t === 2 ? new Rook({ position: [x, y], side: s, power: p, canCastle: cc })
          : new King({ position: [x, y], side: s, power: p, canCastle: cc });

  const assertParity = (b, label) => {
    assert.equals(mb.loadFromBoard(b), true, `${label}: loadFromBoard`);
    const wRef = refExactHalfMillisEvaluate(b, Side.WHITE);
    const bRef = refExactHalfMillisEvaluate(b, Side.BLACK);
    const wGot = evaluateMutable(mb, Side.WHITE);
    const bGot = evaluateMutable(mb, Side.BLACK);
    assert.equals(Object.is(wGot, wRef), true, `${label} W: got=${wGot} ref=${wRef}`);
    assert.equals(Object.is(bGot, bRef), true, `${label} B: got=${bGot} ref=${bRef}`);
    assert.equals(Object.is(evaluate(mb, Side.WHITE), wRef), true, `${label} eval(mb,W)`);
    assert.equals(Object.is(evaluate(mb, Side.BLACK), bRef), true, `${label} eval(mb,B)`);
    // Exact antisymmetry (no -0)
    const negB = bGot === 0 ? 0 : -bGot;
    assert.equals(Object.is(wGot, negB), true, `${label} antisym: W=${wGot} B=${bGot}`);
    // Within <= 0.002 of evaluateStd8x5
    const wStd = evaluate(b, Side.WHITE);
    const bStd = evaluate(b, Side.BLACK);
    assert.equals(Math.abs(wGot - wStd) <= 0.002, true, `${label} W std drift: ${wGot} vs ${wStd}`);
    assert.equals(Math.abs(bGot - bStd) <= 0.002, true, `${label} B std drift: ${bGot} vs ${bStd}`);
  };

  // 1. Extreme powers (|power| > 16) and LUT boundary values
  for (const p of [-50, -17, -16, -15, -1, 0, 1, 15, 16, 17, 50]) {
    const squares = Array.from({ length: 8 }, () => [null, null, null, null, null]);
    squares[0][2] = makePiece(3, Side.BLACK, 2, 0, -p, true);
    squares[7][2] = makePiece(3, Side.WHITE, 2, 7, p, true);
    squares[1][2] = makePiece(2, Side.WHITE, 2, 1, p);
    squares[3][2] = makePiece(1, Side.BLACK, 2, 3, -p);
    squares[1][4] = makePiece(0, Side.WHITE, 4, 1, p);
    squares[6][0] = makePiece(0, Side.BLACK, 0, 6, -p);
    squares[0][0] = makePiece(2, Side.BLACK, 0, 0, -p, true);
    squares[7][4] = makePiece(2, Side.WHITE, 4, 7, p, true);
    assertParity(new Board({ squares, sideToMove: p >= 0 ? Side.WHITE : Side.BLACK }), `extreme-p=${p}`);
  }

  // 2. High mobility / attack weight (n >= 32) fallback paths for Rook & Knight (no Uint16Array overflow)
  {
    const sqR = Array.from({ length: 8 }, () => [null, null, null, null, null]);
    sqR[3][2] = makePiece(2, Side.WHITE, 2, 3, 16); // Rook attacking 4 weak enemy Rooks -> n >> 32
    sqR[1][2] = makePiece(2, Side.BLACK, 2, 1, -16);
    sqR[5][2] = makePiece(2, Side.BLACK, 2, 5, -16);
    sqR[3][0] = makePiece(2, Side.BLACK, 0, 3, -16);
    sqR[3][4] = makePiece(2, Side.BLACK, 4, 3, -16);
    sqR[7][0] = makePiece(3, Side.WHITE, 0, 7, 16);
    sqR[0][4] = makePiece(3, Side.BLACK, 4, 0, -16);
    assertParity(new Board({ squares: sqR, sideToMove: Side.WHITE }), 'rook-high-mob-overflow');

    const sqN = Array.from({ length: 8 }, () => [null, null, null, null, null]);
    sqN[3][2] = makePiece(1, Side.WHITE, 2, 3, 16); // Knight jumping over pawns to attack 4 weak Rooks -> n >> 32
    sqN[2][1] = makePiece(0, Side.WHITE, 1, 2, 0);
    sqN[2][3] = makePiece(0, Side.WHITE, 3, 2, 0);
    sqN[4][1] = makePiece(0, Side.BLACK, 1, 4, 0);
    sqN[4][3] = makePiece(0, Side.BLACK, 3, 4, 0);
    sqN[1][0] = makePiece(2, Side.BLACK, 0, 1, -16);
    sqN[1][4] = makePiece(2, Side.BLACK, 4, 1, -16);
    sqN[5][0] = makePiece(2, Side.BLACK, 0, 5, -16);
    sqN[5][4] = makePiece(2, Side.BLACK, 4, 5, -16);
    sqN[7][2] = makePiece(3, Side.WHITE, 2, 7, 16);
    sqN[0][2] = makePiece(3, Side.BLACK, 2, 0, -16);
    assertParity(new Board({ squares: sqN, sideToMove: Side.WHITE }), 'knight-high-mob-overflow');

    // Exact n=31 (LUT upper bound) and n=32 (fallback lower bound) for Rook
    for (const enemyPow of [2, 1, 0]) {
      const sqB = Array.from({ length: 8 }, () => [null, null, null, null, null]);
      sqB[3][2] = makePiece(2, Side.WHITE, 2, 3, 16);
      sqB[2][2] = makePiece(2, Side.BLACK, 2, 2, enemyPow); // diff = 14 -> 28, 15 -> 30, 16 -> 32
      sqB[7][0] = makePiece(3, Side.WHITE, 0, 7, 0);
      sqB[0][4] = makePiece(3, Side.BLACK, 4, 0, 0);
      assertParity(new Board({ squares: sqB, sideToMove: Side.WHITE }), `rook-n-boundary-ep=${enemyPow}`);
    }
    // Exact n=31 / n=32 boundary for Knight
    for (const enemyPow of [7, 6, 5]) {
      const sqB = Array.from({ length: 8 }, () => [null, null, null, null, null]);
      sqB[3][2] = makePiece(1, Side.WHITE, 2, 3, 16);
      sqB[2][1] = makePiece(0, Side.WHITE, 1, 2, 0);
      sqB[1][0] = makePiece(2, Side.BLACK, 0, 1, enemyPow);
      sqB[7][2] = makePiece(3, Side.WHITE, 2, 7, 0);
      sqB[0][2] = makePiece(3, Side.BLACK, 2, 0, 0);
      assertParity(new Board({ squares: sqB, sideToMove: Side.WHITE }), `knight-n-boundary-ep=${enemyPow}`);
    }
  }

  // 3. 2,600 diverse fuzz boards (pawnless, crowded, extreme powers, promo threats, castled)
  let seed = 0xB68F00D;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  };
  for (let i = 0; i < 2600; i++) {
    const squares = Array.from({ length: 8 }, () => [null, null, null, null, null]);
    const wkx = (rng() * 5) | 0;
    const wky = (rng() * 8) | 0;
    let bkx;
    let bky;
    do {
      bkx = (rng() * 5) | 0;
      bky = (rng() * 8) | 0;
    } while (bkx === wkx && bky === wky);
    const widePow = (i % 5 === 0);
    const randPow = () => widePow ? (((rng() * 61) | 0) - 30) : (((rng() * 19) | 0) - 6);
    squares[wky][wkx] = makePiece(3, Side.WHITE, wkx, wky, randPow(), wky === 7 && wkx === 2);
    squares[bky][bkx] = makePiece(3, Side.BLACK, bkx, bky, randPow(), bky === 0 && bkx === 2);

    const pawnless = (i % 10 === 0);
    const extra = i < 200 ? ((rng() * 4) | 0) : ((rng() * 20) | 0);
    for (let k = 0; k < extra; k++) {
      const x = (rng() * 5) | 0;
      const y = (rng() * 8) | 0;
      if (squares[y][x] !== null) continue;
      const t = pawnless ? (1 + ((rng() * 2) | 0)) : ((rng() * 3) | 0);
      const s = rng() < 0.5 ? Side.WHITE : Side.BLACK;
      squares[y][x] = makePiece(t, s, x, y, randPow(), t === 2 && rng() < 0.3);
    }
    const stm = rng() < 0.5 ? Side.WHITE : Side.BLACK;
    assertParity(new Board({ squares, sideToMove: stm }), `fuzz-${i}`);
  }
});

addTest('B54: diagonal promotion onto friendly ROOK/KNIGHT/PAWN and no early-break masking', () => {
  const makeStdBoard = (pieces, sideToMove = Side.WHITE) => {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    pieces.forEach((p) => { squares[p.y][p.x] = p; });
    return new Board({ squares, sideToMove });
  };

  const assertParity = (b, label) => {
    const mb = new MutableSearchBoard();
    assert.equals(mb.loadFromBoard(b), true, `${label}: loadFromBoard`);
    for (const side of [Side.WHITE, Side.BLACK]) {
      const refVal = refExactHalfMillisEvaluate(b, side);
      const mutVal = evaluateMutable(mb, side);
      const stdVal = evaluate(b, side);
      assert.equals(Object.is(mutVal, refVal), true, `${label} (${side}): mut=${mutVal} !== ref=${refVal}`);
      assert.equals(Math.abs(mutVal - stdVal) <= 0.001 + 1e-12, true, `${label} (${side}): mut=${mutVal} vs std=${stdVal}`);
    }
  };

  // 1. Blocked White pawn at (1, 1) with friendly ROOK on (0, 0) must NOT get +4.0 / +1.5 phantom bonus.
  //    On-turn vs off-turn diff must be 0.0 (no promotion threat).
  const whtAllyRookImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(1, 0, 0), whtRook(0, 0, 0)
  ], Side.WHITE);
  const whtAllyRookOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(1, 0, 0), whtRook(0, 0, 0)
  ], Side.BLACK);
  assertParity(whtAllyRookImm, 'wht-ally-rook-imm');
  assertParity(whtAllyRookOff, 'wht-ally-rook-off');
  assert.equals(
    evaluate(whtAllyRookImm, Side.WHITE) - evaluate(whtAllyRookOff, Side.WHITE),
    0.0,
    'Blocked pawn with friendly ROOK diagonally must have 0 promo tempo diff'
  );
  // Compare against identical board with pawn at (1, 1) replaced? Better: compare with friendly ROOK moved to (0, 0) vs (3, 0):
  // Moving whtRook(0, 0) -> (0, 0) has same base, wait compare with whtKing blocking? Even simpler:
  // Swap whtRook(0, 0) for whtRook(0, 0) with whtPawn at (1, 1) vs whtPawn at (1, 1) with whtRook at (0, 0) and blkKing(4,0).
  // Exact value check via whtAllyRookImm vs same board without pawn? No, compare with whtAllyKingImm (King is ignored!).
  const whtAllyRookNoThreat = makeStdBoard([
    whtKing(0, 0, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(1, 0, 0)
  ], Side.WHITE);
  assert.equals(
    evaluate(whtAllyRookNoThreat, Side.WHITE),
    evaluate(makeStdBoard([
      whtKing(0, 0, 0), blkKing(4, 0, 0),
      whtPawn(1, 1, 0), blkRook(1, 0, 0)
    ], Side.BLACK), Side.WHITE)
  );

  // Exact check for Black pawn at (1, 6) blocked by whtRook(1, 7) with friendly blkRook(0, 7).
  const blkAllyRookImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    blkPawn(1, 6, 0), whtRook(1, 7, 0), blkRook(0, 7, 0)
  ], Side.BLACK);
  const blkAllyRookOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    blkPawn(1, 6, 0), whtRook(1, 7, 0), blkRook(0, 7, 0)
  ], Side.WHITE);
  assertParity(blkAllyRookImm, 'blk-ally-rook-imm');
  assertParity(blkAllyRookOff, 'blk-ally-rook-off');
  assert.equals(
    evaluate(blkAllyRookImm, Side.BLACK) - evaluate(blkAllyRookOff, Side.BLACK),
    0.0,
    'Blocked Black pawn with friendly ROOK diagonally must have 0 promo tempo diff'
  );

  // 2. Blocked pawn on (1, 1) with friendly ROOK on left diagonal (0, 0) and enemy PAWN on right diagonal (2, 0)
  //    MUST still detect the PROMOTION_ATTACK (no early-break masking!).
  //    Enemy PAWN => odds = 1.0 => on-turn +4.0, off-turn +1.5, diff = 2.5.
  const rookLeftEnemyPawnRightImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(1, 0, 0), whtRook(0, 0, 0), blkPawn(2, 0, 0)
  ], Side.WHITE);
  const rookLeftEnemyPawnRightOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(1, 0, 0), whtRook(0, 0, 0), blkPawn(2, 0, 0)
  ], Side.BLACK);
  assertParity(rookLeftEnemyPawnRightImm, 'rook-left-blk-pawn-right-imm');
  assertParity(rookLeftEnemyPawnRightOff, 'rook-left-blk-pawn-right-off');
  const maskedDiffPawn = evaluate(rookLeftEnemyPawnRightImm, Side.WHITE) - evaluate(rookLeftEnemyPawnRightOff, Side.WHITE);
  assert.equals(Math.abs(maskedDiffPawn - 2.5) < 1e-9, true, `Expected PROMOTION_ATTACK vs enemy PAWN diff 2.5, got ${maskedDiffPawn}`);

  // Same with enemy ROOK(0) on right diagonal (2, 0) => odds = 0.5 => on-turn +2.0, off-turn +0.75, diff = 1.25.
  const rookLeftEnemyRookRightImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(1, 0, 0), whtRook(0, 0, 0), blkRook(2, 0, 0)
  ], Side.WHITE);
  const rookLeftEnemyRookRightOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(1, 0, 0), whtRook(0, 0, 0), blkRook(2, 0, 0)
  ], Side.BLACK);
  assertParity(rookLeftEnemyRookRightImm, 'rook-left-blk-rook-right-imm');
  assertParity(rookLeftEnemyRookRightOff, 'rook-left-blk-rook-right-off');
  const maskedDiffRook = evaluate(rookLeftEnemyRookRightImm, Side.WHITE) - evaluate(rookLeftEnemyRookRightOff, Side.WHITE);
  assert.equals(Math.abs(maskedDiffRook - 1.25) < 1e-9, true, `Expected PROMOTION_ATTACK vs enemy ROOK(0) diff 1.25, got ${maskedDiffRook}`);

  // 3. Blocked pawn on (1, 1) with friendly KNIGHT(0) vs KNIGHT(1) vs KNIGHT(2) on (0, 0).
  //    KNIGHT(0): on-turn +1.5, off-turn +0.5 => tempo diff = 1.0
  //    KNIGHT(1): on-turn +0.75, off-turn +0.25 => tempo diff = 0.5
  //    KNIGHT(2): on-turn 0.0, off-turn 0.0 => tempo diff = 0.0
  const k0Imm = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(1, 1, 0), blkRook(1, 0, 0), whtKnight(0, 0, 0)], Side.WHITE);
  const k0Off = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(1, 1, 0), blkRook(1, 0, 0), whtKnight(0, 0, 0)], Side.BLACK);
  const k1Imm = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(1, 1, 0), blkRook(1, 0, 0), whtKnight(0, 0, 1)], Side.WHITE);
  const k1Off = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(1, 1, 0), blkRook(1, 0, 0), whtKnight(0, 0, 1)], Side.BLACK);
  const k2Imm = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(1, 1, 0), blkRook(1, 0, 0), whtKnight(0, 0, 2)], Side.WHITE);
  const k2Off = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(1, 1, 0), blkRook(1, 0, 0), whtKnight(0, 0, 2)], Side.BLACK);
  for (const [b, name] of [[k0Imm, 'k0-imm'], [k0Off, 'k0-off'], [k1Imm, 'k1-imm'], [k1Off, 'k1-off'], [k2Imm, 'k2-imm'], [k2Off, 'k2-off']]) {
    assertParity(b, name);
  }
  assert.equals(Math.abs((evaluate(k0Imm, Side.WHITE) - evaluate(k0Off, Side.WHITE)) - 1.0) < 1e-9, true,
    `Expected KNIGHT(0) tempo diff 1.0, got ${evaluate(k0Imm, Side.WHITE) - evaluate(k0Off, Side.WHITE)}`);
  assert.equals(Math.abs((evaluate(k1Imm, Side.WHITE) - evaluate(k1Off, Side.WHITE)) - 0.5) < 1e-9, true,
    `Expected KNIGHT(1) tempo diff 0.5, got ${evaluate(k1Imm, Side.WHITE) - evaluate(k1Off, Side.WHITE)}`);
  assert.equals(evaluate(k2Imm, Side.WHITE) - evaluate(k2Off, Side.WHITE), 0.0,
    'Expected KNIGHT(2) tempo diff 0.0');

  // Friendly KNIGHT(0) on left diagonal MUST NOT mask a stronger enemy PAWN PROMOTION_ATTACK on right diagonal!
  const k0LeftPawnRightImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(1, 0, 0), whtKnight(0, 0, 0), blkPawn(2, 0, 0)
  ], Side.WHITE);
  const k0LeftPawnRightOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(1, 0, 0), whtKnight(0, 0, 0), blkPawn(2, 0, 0)
  ], Side.BLACK);
  assertParity(k0LeftPawnRightImm, 'k0-left-blk-pawn-right-imm');
  assertParity(k0LeftPawnRightOff, 'k0-left-blk-pawn-right-off');
  // Truncation toward zero turns +0.1625 -> +0.162 and -2.3375 -> -2.337 (diff 2.499 for exact +2.5 pre-truncation).
  assert.equals(
    Math.abs((evaluate(k0LeftPawnRightImm, Side.WHITE) - evaluate(k0LeftPawnRightOff, Side.WHITE)) - 2.5) <= 0.001,
    true,
    'Friendly KNIGHT(0) on left diagonal must not mask enemy PAWN PROMOTION_ATTACK on right diagonal'
  );

  // 4. Blocked pawn on (1, 1) with friendly PAWN on (0, 0) still gets full canPromoQuiet (+4.0 / +1.5, diff 2.5).
  const allyPawnImm = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(1, 1, 0), blkRook(1, 0, 0), whtPawn(0, 0, 0)], Side.WHITE);
  const allyPawnOff = makeStdBoard([whtKing(4, 7, 0), blkKing(4, 0, 0), whtPawn(1, 1, 0), blkRook(1, 0, 0), whtPawn(0, 0, 0)], Side.BLACK);
  assertParity(allyPawnImm, 'ally-pawn-imm');
  assertParity(allyPawnOff, 'ally-pawn-off');
  assert.equals(
    Math.abs((evaluate(allyPawnImm, Side.WHITE) - evaluate(allyPawnOff, Side.WHITE)) - 2.5) < 1e-9,
    true,
    `Expected friendly PAWN promo diff 2.5, got ${evaluate(allyPawnImm, Side.WHITE) - evaluate(allyPawnOff, Side.WHITE)}`
  );

  // 5. Friendly ROOK on (0, 0) and friendly PAWN on (2, 0) still detects canPromoQuiet!
  const rookLeftAllyPawnRightImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(1, 0, 0), whtRook(0, 0, 0), whtPawn(2, 0, 0)
  ], Side.WHITE);
  const rookLeftAllyPawnRightOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(1, 1, 0), blkRook(1, 0, 0), whtRook(0, 0, 0), whtPawn(2, 0, 0)
  ], Side.BLACK);
  assertParity(rookLeftAllyPawnRightImm, 'rook-left-ally-pawn-right-imm');
  assertParity(rookLeftAllyPawnRightOff, 'rook-left-ally-pawn-right-off');
  assert.equals(
    Math.abs((evaluate(rookLeftAllyPawnRightImm, Side.WHITE) - evaluate(rookLeftAllyPawnRightOff, Side.WHITE)) - 2.5) < 1e-9,
    true,
    'Friendly ROOK on left diagonal must not mask friendly PAWN promotion on right diagonal'
  );
});

addTest('B58: simultaneous double-pawn promotion fork bonus', () => {
  const makeStdBoard = (pieces, sideToMove = Side.WHITE) => {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    pieces.forEach((p) => { squares[p.y][p.x] = p; });
    return new Board({ squares, sideToMove });
  };

  const assertParity = (b, label) => {
    const sb = fromBoard(b);
    const mb = new MutableSearchBoard();
    assert.equals(mb.loadFromBoard(b), true, `${label}: loadFromBoard`);
    for (const side of [Side.WHITE, Side.BLACK]) {
      const refStd = refFullEvaluate(b, side);
      const refHm = refExactHalfMillisEvaluate(b, side);
      const stdVal = evaluate(b, side);
      const sbVal = evaluate(sb, side);
      const mutVal = evaluateMutable(mb, side);
      const mutViaEval = evaluate(mb, side);
      assert.equals(Object.is(stdVal, refStd), true, `${label} (${side}) Board: ${stdVal} !== ${refStd}`);
      assert.equals(Object.is(sbVal, refStd), true, `${label} (${side}) SearchBoard: ${sbVal} !== ${refStd}`);
      assert.equals(Object.is(mutVal, refHm), true, `${label} (${side}) mut: ${mutVal} !== ${refHm}`);
      assert.equals(Object.is(mutViaEval, refHm), true, `${label} (${side}) eval(mb): ${mutViaEval} !== ${refHm}`);
      assert.equals(Math.abs(mutVal - stdVal) <= 0.002, true, `${label} (${side}) drift: mut=${mutVal} std=${stdVal}`);
    }
  };

  // 1. Single canPromoQuiet pawn -> 0 fork bonus (on-turn vs off-turn diff = 2.5).
  const oneWhtImm = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(0, 1, 0)], Side.WHITE);
  const oneWhtOff = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(0, 1, 0)], Side.BLACK);
  assertParity(oneWhtImm, 'one-wht-imm');
  assertParity(oneWhtOff, 'one-wht-off');
  assert.equals(
    Math.abs((evaluate(oneWhtImm, Side.WHITE) - evaluate(oneWhtOff, Side.WHITE)) - 2.5) < 1e-9,
    true,
    'Single quiet promo pawn must have 0 fork bonus (tempo diff 2.5)'
  );

  // 2. 2 White canPromoQuiet pawns: +1.0 on-turn (WHITE), +2.0 off-turn (BLACK).
  //    On-turn total bonus = 4.0 + 4.0 + 1.0 = 9.0; off-turn total bonus = 1.5 + 1.5 + 2.0 = 5.0; diff = 4.0.
  const oneWhtRightImm = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(4, 1, 0)], Side.WHITE);
  const oneWhtRightOff = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(4, 1, 0)], Side.BLACK);
  const twoWhtImm = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(0, 1, 0), whtPawn(4, 1, 0)], Side.WHITE);
  const twoWhtOff = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(0, 1, 0), whtPawn(4, 1, 0)], Side.BLACK);
  assertParity(twoWhtImm, 'two-wht-imm');
  assertParity(twoWhtOff, 'two-wht-off');
  assert.equals(
    Math.abs((evaluate(twoWhtImm, Side.WHITE) - (evaluate(oneWhtImm, Side.WHITE) + evaluate(oneWhtRightImm, Side.WHITE))) - 1.0) < 1e-9,
    true,
    '2 White quiet promo pawns on-turn must add +1.0 fork bonus'
  );
  assert.equals(
    Math.abs((evaluate(twoWhtOff, Side.WHITE) - (evaluate(oneWhtOff, Side.WHITE) + evaluate(oneWhtRightOff, Side.WHITE))) - 2.0) < 1e-9,
    true,
    '2 White quiet promo pawns off-turn must add +2.0 fork bonus'
  );
  assert.equals(
    Math.abs((evaluate(twoWhtImm, Side.WHITE) - evaluate(twoWhtOff, Side.WHITE)) - 4.0) < 1e-9,
    true,
    '2 White quiet promo pawns tempo diff must be 4.0 (9.0 - 5.0)'
  );

  // 3 White canPromoQuiet pawns still adds single flat fork bonus (+1.0 on-turn / +2.0 off-turn).
  const oneWhtMidImm = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(1, 1, 0)], Side.WHITE);
  const oneWhtMidOff = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(1, 1, 0)], Side.BLACK);
  const threeWhtImm = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(0, 1, 0), whtPawn(1, 1, 0), whtPawn(4, 1, 0)], Side.WHITE);
  const threeWhtOff = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(0, 1, 0), whtPawn(1, 1, 0), whtPawn(4, 1, 0)], Side.BLACK);
  assertParity(threeWhtImm, 'three-wht-imm');
  assertParity(threeWhtOff, 'three-wht-off');
  assert.equals(
    Math.abs((evaluate(threeWhtImm, Side.WHITE) - (evaluate(oneWhtImm, Side.WHITE) + evaluate(oneWhtMidImm, Side.WHITE) + evaluate(oneWhtRightImm, Side.WHITE))) - 1.0) < 1e-9,
    true,
    '3 White quiet promo pawns on-turn must still add +1.0 fork bonus'
  );
  assert.equals(
    Math.abs((evaluate(threeWhtOff, Side.WHITE) - (evaluate(oneWhtOff, Side.WHITE) + evaluate(oneWhtMidOff, Side.WHITE) + evaluate(oneWhtRightOff, Side.WHITE))) - 2.0) < 1e-9,
    true,
    '3 White quiet promo pawns off-turn must still add +2.0 fork bonus'
  );

  // 3. Symmetric: 2 Black canPromoQuiet pawns (+1.0 on-turn BLACK, +2.0 off-turn WHITE).
  const oneBlkLeftImm = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), blkPawn(0, 6, 0)], Side.BLACK);
  const oneBlkLeftOff = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), blkPawn(0, 6, 0)], Side.WHITE);
  const oneBlkRightImm = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), blkPawn(4, 6, 0)], Side.BLACK);
  const oneBlkRightOff = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), blkPawn(4, 6, 0)], Side.WHITE);
  const twoBlkImm = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), blkPawn(0, 6, 0), blkPawn(4, 6, 0)], Side.BLACK);
  const twoBlkOff = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), blkPawn(0, 6, 0), blkPawn(4, 6, 0)], Side.WHITE);
  assertParity(twoBlkImm, 'two-blk-imm');
  assertParity(twoBlkOff, 'two-blk-off');
  assert.equals(evaluate(twoBlkImm, Side.BLACK), evaluate(twoWhtImm, Side.WHITE), 'Black/White fork symmetry (on-turn)');
  assert.equals(evaluate(twoBlkOff, Side.BLACK), evaluate(twoWhtOff, Side.WHITE), 'Black/White fork symmetry (off-turn)');
  assert.equals(
    Math.abs((evaluate(twoBlkImm, Side.BLACK) - (evaluate(oneBlkLeftImm, Side.BLACK) + evaluate(oneBlkRightImm, Side.BLACK))) - 1.0) < 1e-9,
    true,
    '2 Black quiet promo pawns on-turn must add +1.0 fork bonus'
  );
  assert.equals(
    Math.abs((evaluate(twoBlkOff, Side.BLACK) - (evaluate(oneBlkLeftOff, Side.BLACK) + evaluate(oneBlkRightOff, Side.BLACK))) - 2.0) < 1e-9,
    true,
    '2 Black quiet promo pawns off-turn must add +2.0 fork bonus'
  );

  // 4. Both sides having 2 simultaneous threats:
  //    wStm: wFork=+1.0, bFork=+2.0 -> net fork for WHITE = -1.0 (total eval diff vs independent sums = -1.0).
  //    bStm: wFork=+2.0, bFork=+1.0 -> net fork for WHITE = +1.0 (and mirror exact antisymmetry!).
  const bothWStm = makeStdBoard([
    whtKing(2, 7, 0), blkKing(2, 0, 0),
    whtPawn(0, 1, 0), whtPawn(4, 1, 0),
    blkPawn(0, 6, 0), blkPawn(4, 6, 0)
  ], Side.WHITE);
  const bothBStm = makeStdBoard([
    whtKing(2, 7, 0), blkKing(2, 0, 0),
    whtPawn(0, 1, 0), whtPawn(4, 1, 0),
    blkPawn(0, 6, 0), blkPawn(4, 6, 0)
  ], Side.BLACK);
  assertParity(bothWStm, 'both-w-stm');
  assertParity(bothBStm, 'both-b-stm');
  assert.equals(evaluate(bothWStm, Side.WHITE), evaluate(bothBStm, Side.BLACK), 'Both-sides fork symmetry');
  assert.equals(
    Math.abs((evaluate(bothWStm, Side.WHITE) - (
      evaluate(oneWhtImm, Side.WHITE) + evaluate(oneWhtRightImm, Side.WHITE) +
      evaluate(oneBlkLeftOff, Side.WHITE) + evaluate(oneBlkRightOff, Side.WHITE)
    )) - (-1.0)) < 1e-9,
    true,
    'Both sides 2 threats (WHITE to move) must have net fork -1.0 for WHITE'
  );
  assert.equals(
    Math.abs((evaluate(bothBStm, Side.WHITE) - (
      evaluate(oneWhtOff, Side.WHITE) + evaluate(oneWhtRightOff, Side.WHITE) +
      evaluate(oneBlkLeftImm, Side.WHITE) + evaluate(oneBlkRightImm, Side.WHITE)
    )) - 1.0) < 1e-9,
    true,
    'Both sides 2 threats (BLACK to move) must have net fork +1.0 for WHITE'
  );

  // 5. Friendly Rook diagonally (excluded by B54) does NOT trigger a fork.
  const rookDiagImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(0, 1, 0), // real quiet promo threat
    whtPawn(2, 1, 0), blkRook(2, 0, 0), whtRook(3, 0, 0) // blocked, friendly Rook diag -> NOT canPromoQuiet
  ], Side.WHITE);
  const rookDiagOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(0, 1, 0),
    whtPawn(2, 1, 0), blkRook(2, 0, 0), whtRook(3, 0, 0)
  ], Side.BLACK);
  assertParity(rookDiagImm, 'rook-diag-no-fork-imm');
  assertParity(rookDiagOff, 'rook-diag-no-fork-off');
  assert.equals(
    Math.abs((evaluate(rookDiagImm, Side.WHITE) - evaluate(rookDiagOff, Side.WHITE)) - 2.5) < 1e-9,
    true,
    'Friendly Rook diagonally (B54) must NOT trigger a promotion fork (tempo diff 2.5)'
  );

  // Friendly Knight(0) diagonally (also excluded from canPromoQuiet by B54) does NOT trigger a fork.
  const knightDiagImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(0, 1, 0),
    whtPawn(2, 1, 0), blkRook(2, 0, 0), whtKnight(3, 0, 0)
  ], Side.WHITE);
  const knightDiagOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(0, 1, 0),
    whtPawn(2, 1, 0), blkRook(2, 0, 0), whtKnight(3, 0, 0)
  ], Side.BLACK);
  assertParity(knightDiagImm, 'knight-diag-no-fork-imm');
  assertParity(knightDiagOff, 'knight-diag-no-fork-off');
  assert.equals(
    Math.abs((evaluate(knightDiagImm, Side.WHITE) - evaluate(knightDiagOff, Side.WHITE)) - 3.5) < 1e-9,
    true,
    'Friendly Knight(0) diagonally must NOT trigger a promotion fork (tempo diff 2.5 + 1.0 = 3.5)'
  );

  // 6. 2-step jump pawn (y=2 / y=5) paired with 1-step pawn (y=1 / y=6) DOES trigger a fork.
  const whtOnePlusTwoImm = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(0, 1, 0), whtPawn(4, 2, 0)], Side.WHITE);
  const whtOnePlusTwoOff = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(0, 1, 0), whtPawn(4, 2, 0)], Side.BLACK);
  assertParity(whtOnePlusTwoImm, 'wht-1step-2step-imm');
  assertParity(whtOnePlusTwoOff, 'wht-1step-2step-off');
  assert.equals(
    Math.abs((evaluate(whtOnePlusTwoImm, Side.WHITE) - evaluate(whtOnePlusTwoOff, Side.WHITE)) - 4.0) < 1e-9,
    true,
    'White 1-step + unobstructed 2-step jump pawns must trigger fork (tempo diff 4.0)'
  );

  const whtTwoBlockedImm = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(0, 1, 0), whtPawn(4, 2, 0), blkRook(4, 1, 0)], Side.WHITE);
  const whtTwoBlockedOff = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), whtPawn(0, 1, 0), whtPawn(4, 2, 0), blkRook(4, 1, 0)], Side.BLACK);
  assertParity(whtTwoBlockedImm, 'wht-1step-2step-blocked-imm');
  assertParity(whtTwoBlockedOff, 'wht-1step-2step-blocked-off');
  // Truncation toward zero across opposite signs yields 0.279 - (-2.22) = 2.499 for exact +2.5 pre-truncation.
  assert.equals(
    Math.abs((evaluate(whtTwoBlockedImm, Side.WHITE) - evaluate(whtTwoBlockedOff, Side.WHITE)) - 2.5) <= 0.001 + 1e-12,
    true,
    'Blocked 2-step pawn must NOT trigger fork (tempo diff ~2.5)'
  );

  const blkOnePlusTwoImm = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), blkPawn(0, 6, 0), blkPawn(4, 5, 0)], Side.BLACK);
  const blkOnePlusTwoOff = makeStdBoard([whtKing(2, 7, 0), blkKing(2, 0, 0), blkPawn(0, 6, 0), blkPawn(4, 5, 0)], Side.WHITE);
  assertParity(blkOnePlusTwoImm, 'blk-1step-2step-imm');
  assertParity(blkOnePlusTwoOff, 'blk-1step-2step-off');
  assert.equals(evaluate(blkOnePlusTwoImm, Side.BLACK), evaluate(whtOnePlusTwoImm, Side.WHITE), '1+2 step fork symmetry (on-turn)');
  assert.equals(evaluate(blkOnePlusTwoOff, Side.BLACK), evaluate(whtOnePlusTwoOff, Side.WHITE), '1+2 step fork symmetry (off-turn)');
  assert.equals(
    Math.abs((evaluate(blkOnePlusTwoImm, Side.BLACK) - evaluate(blkOnePlusTwoOff, Side.BLACK)) - 4.0) < 1e-9,
    true,
    'Black 1-step + unobstructed 2-step jump pawns must trigger fork (tempo diff 4.0)'
  );

  // 7. Friendly PAWN diagonally (allowed by B54) paired with empty-front pawn DOES trigger a fork.
  const allyPawnForkImm = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(0, 1, 0),
    whtPawn(2, 1, 0), blkRook(2, 0, 0), whtPawn(3, 0, 0)
  ], Side.WHITE);
  const allyPawnForkOff = makeStdBoard([
    whtKing(4, 7, 0), blkKing(4, 0, 0),
    whtPawn(0, 1, 0),
    whtPawn(2, 1, 0), blkRook(2, 0, 0), whtPawn(3, 0, 0)
  ], Side.BLACK);
  assertParity(allyPawnForkImm, 'ally-pawn-fork-imm');
  assertParity(allyPawnForkOff, 'ally-pawn-fork-off');
  assert.equals(
    Math.abs((evaluate(allyPawnForkImm, Side.WHITE) - evaluate(allyPawnForkOff, Side.WHITE)) - 4.0) < 1e-9,
    true,
    'Friendly PAWN diagonally paired with quiet promo pawn must trigger fork (tempo diff 4.0)'
  );
});

addTest('B12: endgame King centralization, middlegame zero bonus, progressive passed-pawn bonus, and exact parity', () => {
  const makeStdBoard = (pieces, sideToMove = Side.WHITE) => {
    const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
    pieces.forEach((p) => { squares[p.y][p.x] = p; });
    return new Board({ squares, sideToMove });
  };

  const assertParity = (b, label) => {
    const sb = fromBoard(b);
    const mb = new MutableSearchBoard();
    assert.equals(mb.loadFromBoard(b), true, `${label}: loadFromBoard`);
    for (const side of [Side.WHITE, Side.BLACK]) {
      const refStd = refFullEvaluate(b, side);
      const refHm = refExactHalfMillisEvaluate(b, side);
      const stdVal = evaluate(b, side);
      const sbVal = evaluate(sb, side);
      const mutVal = evaluateMutable(mb, side);
      const mutViaEval = evaluate(mb, side);
      assert.equals(Object.is(stdVal, refStd), true, `${label} (${side}) Board: ${stdVal} !== ${refStd}`);
      assert.equals(Object.is(sbVal, refStd), true, `${label} (${side}) SearchBoard: ${sbVal} !== ${refStd}`);
      assert.equals(Object.is(mutVal, refHm), true, `${label} (${side}) mut: ${mutVal} !== ${refHm}`);
      assert.equals(Object.is(mutViaEval, refHm), true, `${label} (${side}) eval(mb): ${mutViaEval} !== ${refHm}`);
    }
  };

  // 1. Endgame (majorMinorCount = 0 <= 2): central/active King > back-rank center > corner, W/B symmetric.
  const wCorner = makeStdBoard([whtKing(0, 7, 0), blkKing(0, 0, 0)]);
  const wStart = makeStdBoard([whtKing(2, 7, 0), blkKing(0, 0, 0)]);
  const wActive = makeStdBoard([whtKing(2, 3, 0), blkKing(0, 0, 0)]);
  const bStart = makeStdBoard([whtKing(0, 7, 0), blkKing(2, 0, 0)]);
  const bActive = makeStdBoard([whtKing(0, 7, 0), blkKing(2, 4, 0)]);
  for (const [b, name] of [[wCorner, 'wCorner'], [wStart, 'wStart'], [wActive, 'wActive'], [bStart, 'bStart'], [bActive, 'bActive']]) {
    assertParity(b, name);
  }
  assert.equals(evaluate(wCorner, Side.WHITE), 0.0, 'Mirrored corner Kings must eval to 0.0');
  assert.equals(evaluate(wStart, Side.WHITE), 0.2, 'Central back-rank King vs corner King must gain +0.2');
  assert.equals(evaluate(wActive, Side.WHITE), 0.6, 'Active central King vs corner King must gain +0.6 (max)');
  assert.equals(evaluate(bStart, Side.BLACK), 0.2, 'Black central back-rank King symmetry');
  assert.equals(evaluate(bActive, Side.BLACK), 0.6, 'Black active central King symmetry');
  assert.equals(evaluate(wActive, Side.WHITE) > evaluate(wStart, Side.WHITE), true);
  assert.equals(evaluate(wStart, Side.WHITE) > evaluate(wCorner, Side.WHITE), true);

  // 2. Boundary: majorMinorCount === 2 applies endgame King bonus; majorMinorCount === 3 applies 0.
  const eg2R = makeStdBoard([
    whtKing(2, 3, 0), blkKing(0, 0, 0),
    whtRook(4, 5, 0), blkRook(4, 2, 0)
  ]);
  const eg2RCtrl = makeStdBoard([
    whtKing(0, 7, 0), blkKing(0, 0, 0),
    whtRook(4, 5, 0), blkRook(4, 2, 0)
  ]);
  assertParity(eg2R, 'eg2R');
  assertParity(eg2RCtrl, 'eg2RCtrl');
  assert.equals(
    evaluate(eg2R, Side.WHITE) > evaluate(eg2RCtrl, Side.WHITE),
    true,
    'majorMinorCount=2 must reward active King'
  );
  // Exact delta is +0.6 (note Rook mobility slightly changes only if King blocks a ray; here Rooks are on file 4).
  assert.equals(
    Math.abs((evaluate(eg2R, Side.WHITE) - evaluate(eg2RCtrl, Side.WHITE)) - 0.6) < 1e-9,
    true,
    'majorMinorCount=2 active King delta must be +0.6'
  );

  // majorMinorCount === 3 (2 Rooks + 1 Knight): 0 King positional bonus!
  const mg3 = makeStdBoard([
    whtKing(2, 3, 0), blkKing(0, 0, 0),
    whtRook(4, 5, 0), blkRook(4, 2, 0), blkKnight(4, 7, 0)
  ]);
  const mg3Corner = makeStdBoard([
    whtKing(0, 7, 0), blkKing(0, 0, 0),
    whtRook(4, 5, 0), blkRook(4, 2, 0), blkKnight(4, 7, 0)
  ]);
  assertParity(mg3, 'mg3');
  assertParity(mg3Corner, 'mg3Corner');
  assert.equals(
    Math.abs((evaluate(mg3, Side.WHITE) - evaluate(mg3Corner, Side.WHITE)) - (-1.0)) < 1e-9,
    true,
    'majorMinorCount=3 must apply B132 middlegame forward-exposure penalty (-1.0 at y=3 vs 0 at y=7)'
  );

  // 3. Progressive passed-pawn bonus strictly increases with advancement and is W/B symmetric.
  //    Measure pure passed-pawn delta: (passed pawn) - (same pawn blocked by distant enemy pawn).
  //    Wait: use empty board with 1 passed pawn at y=6..1 (White) and mirror y=1..6 (Black).
  const wPassedByY = [];
  const bPassedByY = [];
  for (let adv = 0; adv < 6; adv++) {
    const wy = 6 - adv;
    const by = 1 + adv;
    const wb = makeStdBoard([whtPawn(0, wy, 0)], Side.WHITE);
    const bb = makeStdBoard([blkPawn(0, by, 0)], Side.BLACK);
    assertParity(wb, `w-passed-y=${wy}`);
    assertParity(bb, `b-passed-y=${by}`);
    const ws = evaluate(wb, Side.WHITE);
    const bs = evaluate(bb, Side.BLACK);
    assert.equals(ws, bs, `Passed pawn W/B symmetry mismatch at adv=${adv}`);
    // Remove base (1.5) + vertical XY + tactical promo bonus for y=1/2 so we isolate passed bonus strictly.
    const wXy = wy === 5 ? 0.1 : (wy === 4 ? 0.2 : (wy === 3 ? 0.25 : (wy === 2 ? 0.33 : (wy === 1 ? 0.5 : 0))));
    const wTac = (wy === 1 || wy === 2) ? 4.0 : 0;
    const bonus = Math.round((ws - (1.5 + wXy + wTac)) * 1000) / 1000;
    wPassedByY.push(bonus);
    bPassedByY.push(Math.round((bs - (1.5 + wXy + wTac)) * 1000) / 1000);
  }
  assert.deepEquals(wPassedByY, [0.2, 0.3, 0.45, 0.6, 0.8, 1.0]);
  assert.deepEquals(bPassedByY, [0.2, 0.3, 0.45, 0.6, 0.8, 1.0]);
  for (let i = 1; i < wPassedByY.length; i++) {
    assert.equals(wPassedByY[i] > wPassedByY[i - 1], true, `Expected strictly increasing passed bonus at ${i}`);
  }
});

addTest('B28: smooth material-lead trade-down simplification bonus is symmetric and parity-exact', () => {
  const mk = (pieces, stm = Side.WHITE) => {
    const sq = Array.from({ length: 8 }, () => Array(5).fill(null));
    for (const p of pieces) sq[p.y][p.x] = p;
    return new Board({ squares: sq, sideToMove: stm });
  };
  const checkBoth = (b, label) => {
    const mb = new MutableSearchBoard();
    mb.loadFromBoard(b);
    const sW = evaluate(b, Side.WHITE);
    const mW = evaluate(mb, Side.WHITE);
    const sB = evaluate(b, Side.BLACK);
    const mB = evaluate(mb, Side.BLACK);
    assert.equals(sW, mW, `${label} W parity: std=${sW} mut=${mW}`);
    assert.equals(sB, mB, `${label} B parity: std=${sB} mut=${mB}`);
    assert.equals(sW, -sB, `${label} zero-sum: ${sW} vs ${sB}`);
    return sW;
  };
  // White up a rook (+5 raw matDiff=5 >= 4, both sides have non-King pieces) gets +0.20*(6-mm).
  const bWLead1 = mk([whtKing(2, 7, 0), blkKing(2, 0, 0), whtRook(0, 6, 0), whtPawn(3, 6, 0), blkPawn(3, 1, 0)]);
  const bBLead1 = mk([whtKing(2, 7, 0), blkKing(2, 0, 0), blkRook(0, 1, 0), blkPawn(3, 1, 0), whtPawn(3, 6, 0)], Side.BLACK);
  const wLead = checkBoth(bWLead1, 'W-lead-1');
  const bLead = checkBoth(bBLead1, 'B-lead-1');
  assert.equals(wLead, -bLead, `W/B symmetry mismatch: ${wLead} vs ${bLead}`);

  // Equal symmetric position stays exactly 0 (no bonus triggered when |matDiff| < 4).
  const bEq = mk([whtKing(2, 7, 0), blkKing(2, 0, 0), whtRook(0, 6, 0), blkRook(0, 1, 0)]);
  assert.equals(checkBoth(bEq, 'equal'), 0, 'Equal board must stay 0');

  // Monotonic: trading a pair of equal rooks while up a rook (mm=3 -> mm=1) increases score!
  const bWLead3 = mk([whtKing(2, 7, 0), blkKing(2, 0, 0), whtRook(0, 6, 0), whtRook(4, 6, 0), blkRook(4, 1, 0), whtPawn(3, 6, 0), blkPawn(3, 1, 0)]);
  const wLead3 = checkBoth(bWLead3, 'W-lead-3');
  assert.equals(wLead > wLead3, true, `Expected fewer major/minors (${wLead}) to score higher than more (${wLead3}) at same +5 lead`);
});
