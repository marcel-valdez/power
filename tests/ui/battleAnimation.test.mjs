// jshint esversion: 6

import { addTest, assert } from '../test_framework.mjs';
import { Board, EngineOutcome } from '../../core/board.mjs';
import { Pawn } from '../../core/pawn.mjs';
import { Knight } from '../../core/knight.mjs';
import { Rook } from '../../core/rook.mjs';
import { King } from '../../core/king.mjs';
import { MoveType, Side, Winner } from '../../core/power.common.mjs';
import {
  BattlePhase,
  detectBattle,
  getBattleCellClass
} from '../../ui/battleAnimation.mjs';

function makeEmptyBoard(pieces = [], extra = {}) {
  const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
  for (const piece of pieces) {
    squares[piece.y][piece.x] = piece;
  }
  return new Board(Object.assign({ squares }, extra));
}

addTest('detectBattle returns null for non-battle moves and invalid inputs', () => {
  const moveBoard = makeEmptyBoard([
    new Pawn({ position: [2, 6], side: Side.WHITE }),
    new Pawn({ position: [1, 5], side: Side.WHITE }),
    new Rook({ position: [0, 7], side: Side.WHITE }),
    new King({ position: [2, 7], side: Side.WHITE }),
    new Rook({ position: [4, 7], side: Side.WHITE }),
    new Pawn({ position: [0, 1], side: Side.WHITE })
  ]);

  // MOVE
  const afterMove = moveBoard.makeMove([2, 6], [2, 5]);
  assert.isNull(detectBattle(moveBoard, afterMove, [2, 6], [2, 5]));

  // SACRIFICE
  const afterSacrifice = moveBoard.makeMove([2, 6], [1, 5]);
  assert.isNull(detectBattle(moveBoard, afterSacrifice, [2, 6], [1, 5]));

  // CASTLE
  const afterCastle = moveBoard.makeMove([2, 7], [4, 7]);
  assert.isNull(detectBattle(moveBoard, afterCastle, [2, 7], [4, 7]));

  // PROMOTION
  const afterPromotion = moveBoard.makeMove([0, 1], [0, 0]);
  assert.isNull(detectBattle(moveBoard, afterPromotion, [0, 1], [0, 0]));

  // Unchanged board (invalid move), missing inputs, empty source
  assert.isNull(detectBattle(moveBoard, moveBoard, [2, 6], [2, 7]));
  assert.isNull(detectBattle(null, afterMove, [2, 6], [2, 5]));
  assert.isNull(detectBattle(moveBoard, null, [2, 6], [2, 5]));
  assert.isNull(detectBattle(moveBoard, afterMove, null, [2, 5]));
  assert.isNull(detectBattle(moveBoard, afterMove, [2, 6], null));
  assert.isNull(detectBattle(moveBoard, afterMove, [3, 4], [3, 3]));
});

addTest('detectBattle detects ATTACK when attacker or defender wins', () => {
  const board = makeEmptyBoard([
    new Pawn({ position: [2, 4], side: Side.WHITE }),
    new Knight({ position: [3, 3], side: Side.BLACK })
  ]);

  const attackerWinBoard = board.makeMove([2, 4], [3, 3], EngineOutcome.ALWAYS_WIN);
  assert.deepEquals(
    detectBattle(board, attackerWinBoard, [2, 4], [3, 3]),
    {
      moveType: MoveType.ATTACK,
      attackerPos: [2, 4],
      defenderPos: [3, 3],
      winner: Winner.ATTACKER
    }
  );

  const defenderWinBoard = board.makeMove([2, 4], [3, 3], EngineOutcome.ALWAYS_LOSE);
  assert.deepEquals(
    detectBattle(board, defenderWinBoard, [2, 4], [3, 3]),
    {
      moveType: MoveType.ATTACK,
      attackerPos: [2, 4],
      defenderPos: [3, 3],
      winner: Winner.DEFENDER
    }
  );
});

addTest('detectBattle detects PROMOTION_ATTACK when attacker or defender wins', () => {
  const board = makeEmptyBoard([
    new Pawn({ position: [0, 1], side: Side.WHITE }),
    new Rook({ position: [1, 0], side: Side.BLACK })
  ]);

  const attackerWinBoard = board.makeMove([0, 1], [1, 0], EngineOutcome.ALWAYS_WIN);
  assert.equals(true, attackerWinBoard.pendingPromotion);
  assert.deepEquals(
    detectBattle(board, attackerWinBoard, [0, 1], [1, 0]),
    {
      moveType: MoveType.PROMOTION_ATTACK,
      attackerPos: [0, 1],
      defenderPos: [1, 0],
      winner: Winner.ATTACKER
    }
  );

  const defenderWinBoard = board.makeMove([0, 1], [1, 0], EngineOutcome.ALWAYS_LOSE);
  assert.equals(false, defenderWinBoard.pendingPromotion);
  assert.deepEquals(
    detectBattle(board, defenderWinBoard, [0, 1], [1, 0]),
    {
      moveType: MoveType.PROMOTION_ATTACK,
      attackerPos: [0, 1],
      defenderPos: [1, 0],
      winner: Winner.DEFENDER
    }
  );
});

addTest('detectBattle detects EN_PASSANT_ATTACK with defenderPos at [dst[0], src[1]]', () => {
  const blackEnPassantPawn = new Pawn({ position: [3, 4], side: Side.BLACK });
  const whiteBoard = makeEmptyBoard([
    new Pawn({ position: [4, 4], side: Side.WHITE }),
    blackEnPassantPawn
  ], { enPassant: blackEnPassantPawn });

  const whiteWinBoard = whiteBoard.makeMove([4, 4], [3, 3], EngineOutcome.ALWAYS_WIN);
  assert.deepEquals(
    detectBattle(whiteBoard, whiteWinBoard, [4, 4], [3, 3]),
    {
      moveType: MoveType.EN_PASSANT_ATTACK,
      attackerPos: [4, 4],
      defenderPos: [3, 4],
      winner: Winner.ATTACKER
    }
  );

  const whiteLoseBoard = whiteBoard.makeMove([4, 4], [3, 3], EngineOutcome.ALWAYS_LOSE);
  assert.deepEquals(
    detectBattle(whiteBoard, whiteLoseBoard, [4, 4], [3, 3]),
    {
      moveType: MoveType.EN_PASSANT_ATTACK,
      attackerPos: [4, 4],
      defenderPos: [3, 4],
      winner: Winner.DEFENDER
    }
  );

  const whiteEnPassantPawn = new Pawn({ position: [2, 3], side: Side.WHITE });
  const blackBoard = makeEmptyBoard([
    new Pawn({ position: [1, 3], side: Side.BLACK }),
    whiteEnPassantPawn
  ], { enPassant: whiteEnPassantPawn });

  const blackWinBoard = blackBoard.makeMove([1, 3], [2, 4], EngineOutcome.ALWAYS_WIN);
  assert.deepEquals(
    detectBattle(blackBoard, blackWinBoard, [1, 3], [2, 4]),
    {
      moveType: MoveType.EN_PASSANT_ATTACK,
      attackerPos: [1, 3],
      defenderPos: [2, 3],
      winner: Winner.ATTACKER
    }
  );

  const blackLoseBoard = blackBoard.makeMove([1, 3], [2, 4], EngineOutcome.ALWAYS_LOSE);
  assert.deepEquals(
    detectBattle(blackBoard, blackLoseBoard, [1, 3], [2, 4]),
    {
      moveType: MoveType.EN_PASSANT_ATTACK,
      attackerPos: [1, 3],
      defenderPos: [2, 3],
      winner: Winner.DEFENDER
    }
  );
});

addTest('getBattleCellClass applies battle-vibrate and battle-fade-out per phase and winner', () => {
  assert.equals(getBattleCellClass(null, 2, 4), '');
  assert.equals(getBattleCellClass(undefined, 2, 4), '');

  const baseDefenderWins = {
    moveType: MoveType.ATTACK,
    attackerPos: [2, 4],
    defenderPos: [3, 3],
    winner: Winner.DEFENDER
  };
  const baseAttackerWins = {
    moveType: MoveType.EN_PASSANT_ATTACK,
    attackerPos: [4, 4],
    defenderPos: [3, 4],
    winner: Winner.ATTACKER
  };

  // Phase 1: VIBRATING shakes both attacker and defender only
  const vibDef = Object.assign({}, baseDefenderWins, { phase: BattlePhase.VIBRATING });
  assert.equals(getBattleCellClass(vibDef, 2, 4), 'battle-vibrate');
  assert.equals(getBattleCellClass(vibDef, 3, 3), 'battle-vibrate');
  assert.equals(getBattleCellClass(vibDef, 0, 0), '');

  const vibEp = Object.assign({}, baseAttackerWins, { phase: BattlePhase.VIBRATING });
  assert.equals(getBattleCellClass(vibEp, 4, 4), 'battle-vibrate');
  assert.equals(getBattleCellClass(vibEp, 3, 4), 'battle-vibrate');
  assert.equals(getBattleCellClass(vibEp, 3, 3), '');

  // Phase 2: FADING when defender wins fades attacker and stops defender
  const fadeDefWins = Object.assign({}, baseDefenderWins, { phase: BattlePhase.FADING });
  assert.equals(getBattleCellClass(fadeDefWins, 2, 4), 'battle-fade-out');
  assert.equals(getBattleCellClass(fadeDefWins, 3, 3), '');
  assert.equals(getBattleCellClass(fadeDefWins, 0, 0), '');

  // Phase 2: FADING when attacker wins fades defender and stops attacker
  const fadeAtkWins = Object.assign({}, baseAttackerWins, { phase: BattlePhase.FADING });
  assert.equals(getBattleCellClass(fadeAtkWins, 3, 4), 'battle-fade-out');
  assert.equals(getBattleCellClass(fadeAtkWins, 4, 4), '');
  assert.equals(getBattleCellClass(fadeAtkWins, 3, 3), '');

  // Unknown phase returns empty string
  const unknownPhase = Object.assign({}, baseDefenderWins, { phase: 'DONE' });
  assert.equals(getBattleCellClass(unknownPhase, 2, 4), '');
  assert.equals(getBattleCellClass(unknownPhase, 3, 3), '');
});
