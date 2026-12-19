// jshint esversion: 8
import { addTest, assert } from '../../tests/test_framework.mjs';
import { Board } from '../../core/board.mjs';
import { Pawn } from '../../core/pawn.mjs';
import { Knight } from '../../core/knight.mjs';
import { King } from '../../core/king.mjs';
import { GameStatus, PieceType, Side } from '../../core/power.common.mjs';
import utils from '../../core/utils.mjs';
import Matchmaker from '../../server/matchmaker.mjs';

const { timeout } = utils;

function makeEmptyBoard(pieces = [], extra = {}) {
  const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
  for (const piece of pieces) {
    squares[piece.y][piece.x] = piece;
  }
  return new Board(Object.assign({ squares }, extra));
}

addTest(
  'Can wait for opponent',
  () => {
    // given
    const target = new Matchmaker();
    const player =
      { id: 123, opponentFound: ({ opponentId }) => player.opponent = opponentId };
    // when
    target.findOpponent(player);
    // then
    assert.equals(player.opponent, undefined);
  }
);

addTest(
  'Can\'t matchmake a player against themselves',
  async () => {
    // given
    const target = new Matchmaker();
    const player =
      { id: 123, opponentFound: ({ opponentId }) => player.opponent = opponentId };

    await target.findOpponent(player);
    await timeout(10);
    // when
    const foundOpponent = await target.findOpponent(player);
    // then
    assert.equals(foundOpponent, false);
    assert.isNull(player.opponent);
  }
);


addTest(
  'Can Match-make two opponents',
  async () => {
    // given
    const target = new Matchmaker();
    const player1 =
      { id: 123, opponentFound: ({ opponentId }) => player1.opponent = opponentId };
    const player2 =
      { id: 456, opponentFound: ({ opponentId }) => player2.opponent = opponentId };

    await target.findOpponent(player1);

    // when
    await target.findOpponent(player2);
    // then
    assert.equals(player1.opponent, player2.id);
    assert.equals(player2.opponent, player1.id);
  }
);

addTest(
  'Can Match-make three opponents',
  async () => {
    // given
    const target = new Matchmaker();
    const player1 =
      { id: 123, opponentFound: ({ opponentId: id }) => player1.opponent = id };
    const player2 =
      { id: 456, opponentFound: ({ opponentId: id }) => player2.opponent = id };
    const player3 =
      { id: 789, opponentFound: ({ opponentId: id }) => player3.opponent = id };

    await target.findOpponent(player1);
    await target.findOpponent(player2);
    // when
    await target.findOpponent(player3);
    // then
    assert.equals(player1.opponent, player2.id);
    assert.equals(player2.opponent, player1.id);
    assert.equals(player3.opponent, undefined);
  });

addTest('removePlayerFromQueue returns true when removed and false when absent', async () => {
  const target = new Matchmaker();
  await target.findOpponent({ id: 'p1', opponentFound: () => {} });

  assert.equals(await target.removePlayerFromQueue('p1'), true);
  assert.equals(await target.removePlayerFromQueue('p1'), false);
});

addTest('Can get match between two players',
  () => {
    // given
    const matchId = 'p1p2';
    const target = new Matchmaker();
    const storedMatch = target._createMatch('p1', 'p2');
    // when
    const match = target.getMatch(matchId);
    // then
    assert.notNull(match);
    assert.equals(match, storedMatch);
    assert.notNull(match.board);
    assert.areSame(target.getMatchByPlayerId('p1'), storedMatch);
    assert.areSame(target.getMatchByPlayerId('p2'), storedMatch);
  });

addTest('Gets the same instance if requested twice',
  () => {
    // given
    const player1Id = '123';
    const player2Id = '456';
    const target = new Matchmaker();
    const theMatch = target.getMatch(player1Id, player2Id);
    // when
    const otherMatch = target.getMatch(player1Id, player2Id);
    // then
    assert.areSame(theMatch, otherMatch);
  });

addTest(
  'Performing a user action returns the updated match state',
  () => {
    // given
    const target = new Matchmaker();
    const origMatch = target._createMatch('p1', 'p2');
    const matchId = origMatch.id;
    assert.notNull(origMatch.board.getPieceAt(0, 6));
    // when
    const match = target.performUserAction(matchId, {
      playerId: origMatch.white,
      src: [0, 6],
      dst: [0, 5]
    });
    // then
    assert.notNull(match);
    assert.notNull(match.board);
    assert.notDeepEquals(match.board.getRows(), origMatch.board.getRows());
    assert.isNull(match.board.getPieceAt(0, 6));
    assert.notNull(origMatch.board.getPieceAt(0, 6));
    assert.equals(
      match.board.getPieceAt(0, 5).type,
      origMatch.board.getPieceAt(0, 6).type);
    assert.equals(match.board.sideToMove, Side.BLACK);
  }
);

addTest(
  'Performing a user action updates the stored match',
  () => {
    // given
    const target = new Matchmaker();
    const origMatch = target._createMatch('p1', 'p2');
    const matchId = origMatch.id;
    const updatedMatch = target.performUserAction(matchId, {
      playerId: origMatch.white,
      src: [0, 6],
      dst: [0, 5]
    });
    // when
    const storedMatch = target.getMatch(matchId);
    // then
    assert.notNull(storedMatch);
    assert.notNull(storedMatch.board);
    assert.areSame(storedMatch, updatedMatch);
  }
);

addTest('Rejects unauthorized, out-of-turn, wrong-side, and out-of-bounds actions', () => {
  const target = new Matchmaker();
  const origMatch = target._createMatch('p1', 'p2');
  const matchId = origMatch.id;

  // Missing playerId
  assert.isNull(target.performUserAction(matchId, { src: [0, 6], dst: [0, 5] }));
  // Outsider
  assert.isNull(target.performUserAction(matchId, { playerId: 'outsider', src: [0, 6], dst: [0, 5] }));
  // Out of turn (black on white's turn)
  assert.isNull(target.performUserAction(matchId, { playerId: origMatch.black, src: [0, 1], dst: [0, 2] }));
  // Wrong piece color (white moving black piece)
  assert.isNull(target.performUserAction(matchId, { playerId: origMatch.white, src: [0, 1], dst: [0, 2] }));
  // Out of bounds / same square / invalid move
  assert.isNull(target.performUserAction(matchId, { playerId: origMatch.white, src: [-1, 6], dst: [0, 5] }));
  assert.isNull(target.performUserAction(matchId, { playerId: origMatch.white, src: [0, 6], dst: [0, 6] }));
  assert.isNull(target.performUserAction(matchId, { playerId: origMatch.white, src: [0, 6], dst: [0, 2] }));
  // Stored match must remain unchanged
  assert.areSame(target.getMatch(matchId), origMatch);
});

addTest('Handles promotion and rejects missing or invalid promotion choice', () => {
  const target = new Matchmaker();
  const board = makeEmptyBoard([
    new Pawn({ position: [0, 1], side: Side.WHITE }),
    new King({ position: [2, 7], side: Side.WHITE }),
    new King({ position: [2, 0], side: Side.BLACK })
  ]);
  const origMatch = { id: 'promo', board, white: 'w', black: 'b' };
  target._updateMatch(origMatch);

  assert.isNull(target.performUserAction('promo', { playerId: 'w', src: [0, 1], dst: [0, 0] }));
  assert.isNull(target.performUserAction('promo', { playerId: 'w', src: [0, 1], dst: [0, 0], promotion: PieceType.KING }));
  assert.areSame(target.getMatch('promo'), origMatch);

  const promoted = target.performUserAction('promo', {
    playerId: 'w',
    src: [0, 1],
    dst: [0, 0],
    promotion: PieceType.ROOK
  });
  assert.equals(promoted.board.pendingPromotion, false);
  assert.equals(promoted.board.getPieceAt(0, 0).type, PieceType.ROOK);
  assert.equals(promoted.board.sideToMove, Side.BLACK);
});

addTest('Promotes pawn to 0 power when sacrificing an ally onto the promotion rank', () => {
  const target = new Matchmaker();
  const board = makeEmptyBoard([
    new Pawn({ position: [1, 1], side: Side.WHITE, power: -2 }),
    new Knight({ position: [0, 0], side: Side.WHITE, power: 2 }),
    new King({ position: [2, 7], side: Side.WHITE }),
    new King({ position: [2, 0], side: Side.BLACK })
  ]);
  const origMatch = { id: 'promo-sac', board, white: 'w', black: 'b' };
  target._updateMatch(origMatch);

  assert.isNull(target.performUserAction('promo-sac', { playerId: 'w', src: [1, 1], dst: [0, 0] }));
  assert.areSame(target.getMatch('promo-sac'), origMatch);

  const promoted = target.performUserAction('promo-sac', {
    playerId: 'w',
    src: [1, 1],
    dst: [0, 0],
    promotion: PieceType.ROOK
  });
  assert.equals(promoted.board.pendingPromotion, false);
  assert.equals(promoted.board.getPieceAt(0, 0).type, PieceType.ROOK);
  assert.equals(promoted.board.getPieceAt(0, 0).power, 0);
  assert.isNull(promoted.board.getPieceAt(1, 1));
  assert.equals(promoted.board.sideToMove, Side.BLACK);
});

addTest('Handles resign and cleans up finished match from memory', () => {
  const target = new Matchmaker();
  const origMatch = target._createMatch('p1', 'p2');
  const matchId = origMatch.id;

  const resigned = target.performUserAction(matchId, {
    playerId: origMatch.black,
    resign: true
  });
  assert.equals(resigned.board.gameStatus, GameStatus.WHITE_WON);
  assert.equals(resigned.resignedSide, Side.BLACK);
  assert.isNull(target.getMatch(matchId));
  assert.isNull(target.getMatchByPlayerId('p1'));
  assert.isNull(target.getMatchByPlayerId('p2'));
});

addTest('leaveMatch removes match and returns opponent info', () => {
  const target = new Matchmaker();
  const origMatch = target._createMatch('p1', 'p2');

  const abandoned = target.leaveMatch(origMatch.white);
  assert.notNull(abandoned);
  assert.equals(abandoned.match.id, origMatch.id);
  assert.equals(abandoned.leavingSide, Side.WHITE);
  assert.equals(abandoned.opponentId, origMatch.black);
  assert.isNull(target.getMatch(origMatch.id));
  assert.isNull(target.getMatchByPlayerId('p1'));
  assert.isNull(target.getMatchByPlayerId('p2'));
  assert.isNull(target.leaveMatch(origMatch.black));
});

addTest('Cleans up match when board reaches terminal game status', () => {
  const target = new Matchmaker();
  const board = makeEmptyBoard([
    new Pawn({ position: [0, 6], side: Side.WHITE }),
    new Pawn({ position: [0, 1], side: Side.BLACK })
  ], { gameStatus: GameStatus.IN_PROGRESS });
  // Simulate 3-fold repetition via positionHistory count 2 before repeating back
  const origMatch = { id: 'end-test', board, white: 'w', black: 'b' };
  target._updateMatch(origMatch);

  // Move white pawn down to create a resign-free check via draw status on next copy
  const drawBoard = board.copy({ gameStatus: GameStatus.DRAW });
  target._updateMatch({ id: 'already-ended', board: drawBoard, white: 'x', black: 'y' });
  assert.isNull(target.performUserAction('already-ended', {
    playerId: 'x',
    resign: true
  }));

  // Verify cleanup when a match reaches DRAW through performUserAction
  const pawnA = new Pawn({ position: [2, 6], side: Side.WHITE });
  const movedOnce = makeEmptyBoard([pawnA]).makeMove([2, 6], [2, 5]);
  const key = Object.keys(movedOnce.positionHistory).find(k => k.includes('BLACK'));
  const preDrawBoard = makeEmptyBoard([pawnA], {
    positionHistory: { [key]: 2 }
  });
  target._updateMatch({ id: 'draw-match', board: preDrawBoard, white: 'dw', black: 'db' });
  const drawResult = target.performUserAction('draw-match', {
    playerId: 'dw',
    src: [2, 6],
    dst: [2, 5]
  });
  assert.equals(drawResult.board.gameStatus, GameStatus.DRAW);
  assert.isNull(target.getMatch('draw-match'));
  assert.isNull(target.getMatchByPlayerId('dw'));
  assert.isNull(target.getMatchByPlayerId('db'));
});