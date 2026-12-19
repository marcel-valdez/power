// jshint esversion: 8

import { addTest, assert } from '../test_framework.mjs';
import { Board, EngineOutcome } from '../../core/board.mjs';
import { King } from '../../core/king.mjs';
import { Knight } from '../../core/knight.mjs';
import { Pawn } from '../../core/pawn.mjs';
import { GameStatus, PieceType, Side } from '../../core/power.common.mjs';
import { OnlineStatus } from '../../multiplayer/common.mjs';
import { BoardUi } from '../../ui/board.mjs';
import { BottomToolbar } from '../../ui/bottomToolbar.mjs';
import { CpuSide, resolveSidesForCpuSide } from '../../ui/sideSelector.mjs';
import { UndoButton } from '../../ui/undoButton.mjs';
import { RedoButton } from '../../ui/redoButton.mjs';
import { DifficultySelector } from '../../ui/difficultySelector.mjs';

function makeEmptyBoard(pieces = [], extra = {}) {
  const squares = Array.from({ length: 8 }, () => Array(5).fill(null));
  for (const piece of pieces) {
    squares[piece.y][piece.x] = piece;
  }
  return new Board(Object.assign({ squares }, extra));
}

function createFakeBoardUi() {
  const engineCalls = [];
  const mpCalls = [];
  const fakeEngine = {
    ignoreIncomingMove: () => engineCalls.push(['ignore']),
    configure: (cfg) => engineCalls.push(['configure', cfg]),
    makeMove: (board, side) => engineCalls.push(['makeMove', side])
  };
  const fakeMp = {
    connect: () => mpCalls.push(['connect']),
    disconnect: () => mpCalls.push(['disconnect']),
    findMatch: () => mpCalls.push(['findMatch']),
    sendMove: (action) => mpCalls.push(['sendMove', action]),
    resign: () => mpCalls.push(['resign'])
  };

  const ui = new BoardUi({
    engineClient: fakeEngine,
    multiplayerClient: fakeMp
  });
  // Mirror Preact state updates synchronously for unit tests
  ui.setState = (next) => { ui.state = next; };

  return { ui, engineCalls, mpCalls };
}

function findVNodes(node, predicate, out = []) {
  if (!node || typeof node !== 'object') {
    return out;
  }
  if (Array.isArray(node)) {
    node.forEach((item) => findVNodes(item, predicate, out));
    return out;
  }
  if (predicate(node)) {
    out.push(node);
  }
  const children = node.props && node.props.children;
  if (Array.isArray(children)) {
    children.forEach((child) => findVNodes(child, predicate, out));
  } else if (children && typeof children === 'object') {
    findVNodes(children, predicate, out);
  }
  return out;
}

addTest('resolveSidesForCpuSide supports ONLINE while staying backwards compatible', () => {
  assert.deepEquals(resolveSidesForCpuSide(CpuSide.ONLINE), {
    cpuSide: CpuSide.ONLINE,
    opponentSide: Side.BLACK,
    playerSide: Side.WHITE
  });
  assert.deepEquals(resolveSidesForCpuSide(CpuSide.BLACK), {
    cpuSide: Side.BLACK,
    opponentSide: Side.BLACK,
    playerSide: Side.WHITE
  });
});

addTest('BottomToolbar disables Undo, Redo, and Difficulty in ONLINE mode', () => {
  const toolbar = new BottomToolbar();
  const vnode = toolbar.render({
    cpuSide: CpuSide.ONLINE,
    undoDisabled: true,
    canRedo: false
  }, {});

  const undoNodes = findVNodes(vnode, (n) => n.type === UndoButton);
  const redoNodes = findVNodes(vnode, (n) => n.type === RedoButton);
  const diffNodes = findVNodes(vnode, (n) => n.type === DifficultySelector);

  assert.equals(undoNodes[0].props.disabled, true);
  assert.equals(redoNodes[0].props.disabled, true);
  assert.equals(diffNodes[0].props.disabled, true);
});

addTest('BoardUi Online PvP lifecycle: connect, search, cancel back to local', () => {
  const { ui, mpCalls } = createFakeBoardUi();

  ui.selectCpuSide(CpuSide.ONLINE);
  assert.equals(ui.cpuSide, CpuSide.ONLINE);
  assert.equals(ui.state.onlineStatus, OnlineStatus.CONNECTING);
  assert.deepEquals(mpCalls, [['connect']]);

  ui.onOnlineConnected();
  assert.equals(ui.state.onlineStatus, OnlineStatus.SEARCHING);
  assert.equals(ui.state.onlineMessage, 'Searching for opponent...');
  assert.deepEquals(mpCalls, [['connect'], ['findMatch']]);

  // Cancel returns to local mode and disconnects
  ui.leaveOnlineMode();
  assert.equals(ui.cpuSide, CpuSide.BLACK);
  assert.equals(ui.state.onlineStatus, OnlineStatus.IDLE);
  assert.deepEquals(mpCalls, [['connect'], ['findMatch'], ['disconnect']]);
});

addTest('BoardUi Online PvP: match start as Black flips orientation and waits for White', () => {
  const { ui, engineCalls, mpCalls } = createFakeBoardUi();

  ui.selectCpuSide(CpuSide.ONLINE);
  ui.onOnlineConnected();
  ui.onOnlineMatchStarted({ playerSide: Side.BLACK });

  assert.equals(ui.state.onlineStatus, OnlineStatus.PLAYING);
  assert.equals(ui.playerSide, Side.BLACK);
  assert.equals(ui.opponentSide, Side.WHITE);
  assert.equals(ui.currentSide, Side.WHITE);

  // Clicking during opponent's turn is ignored
  ui.clickPiece([0, 1]);
  assert.isNull(ui.selectedPos);

  // Undo / Redo are no-ops
  ui.undoLastMove();
  ui.redoLastMove();

  // Resign sends resign without mutating local board
  ui.resignGame();
  assert.equals(ui.board.gameStatus, GameStatus.IN_PROGRESS);
  assert.deepEquals(mpCalls.slice(-1), [['resign']]);

  // Local engine is never asked to move
  const engineMoves = engineCalls.filter((c) => c[0] === 'makeMove');
  assert.equals(engineMoves.length, 0);

  // Render disables undo/redo and shows spinner below status bar instead of a blocking modal
  const rendered = ui.render({}, ui.state);
  const toolbarNodes = findVNodes(rendered, (n) => n.type === BottomToolbar);
  assert.equals(toolbarNodes[0].props.undoDisabled, true);
  assert.equals(toolbarNodes[0].props.canRedo, false);
  const modalNodes = findVNodes(
    rendered,
    (n) => n.props && typeof n.props.class === 'string' && n.props.class.includes('modal')
  );
  assert.equals(modalNodes.length, 0);
  const statusBarNodes = findVNodes(
    rendered,
    (n) => n.props && typeof n.props.class === 'string' && n.props.class.includes('online-status-bar')
  );
  assert.equals(statusBarNodes.length, 1);
  const spinnerNodes = findVNodes(
    rendered,
    (n) => n.props && typeof n.props.class === 'string' && n.props.class.includes('online-spinner')
  );
  assert.equals(spinnerNodes.length, 1);
});

addTest('BoardUi Online PvP: sends move and promotion, reconciles BOARD_UPDATE, runs battle animation', async () => {
  const { ui, mpCalls, engineCalls } = createFakeBoardUi();

  ui.selectCpuSide(CpuSide.ONLINE);
  ui.onOnlineConnected();
  ui.onOnlineMatchStarted({ playerSide: Side.WHITE });

  // On player's own turn, status bar renders without spinner or modal
  const whiteTurnRendered = ui.render({}, ui.state);
  assert.equals(
    findVNodes(
      whiteTurnRendered,
      (n) => n.props && typeof n.props.class === 'string' && n.props.class.includes('online-status-bar')
    ).length,
    1
  );
  assert.equals(
    findVNodes(
      whiteTurnRendered,
      (n) => n.props && typeof n.props.class === 'string' && n.props.class.includes('online-spinner')
    ).length,
    0
  );
  assert.equals(
    findVNodes(
      whiteTurnRendered,
      (n) => n.props && typeof n.props.class === 'string' && n.props.class.includes('modal')
    ).length,
    0
  );

  // White plays [0,6] -> [0,5]
  ui.clickPiece([0, 6]);
  ui.clickPiece([0, 5]);
  assert.deepEquals(mpCalls.slice(-1), [['sendMove', { src: [0, 6], dst: [0, 5] }]]);
  assert.equals(ui.state.pendingOnlineMove, true);

  // Local engine must NOT run
  assert.equals(engineCalls.filter((c) => c[0] === 'makeMove').length, 0);

  // Authoritative BOARD_UPDATE arrives from server
  const serverAfterWhite = new Board().makeMove([0, 6], [0, 5]);
  ui.onOnlineBoardUpdate({
    board: serverAfterWhite.toJson(),
    src: [0, 6],
    dst: [0, 5]
  });
  assert.equals(ui.state.pendingOnlineMove, false);
  assert.equals(ui.currentSide, Side.BLACK);
  assert.deepEquals(ui.src, [0, 6]);
  assert.deepEquals(ui.dst, [0, 5]);

  // Promotion flow: pawn at [0,1] moves to [0,0], waits for promotion choice before sending
  const promoBoard = makeEmptyBoard([
    new Pawn({ position: [0, 1], side: Side.WHITE }),
    new King({ position: [2, 7], side: Side.WHITE }),
    new King({ position: [2, 0], side: Side.BLACK })
  ]);
  ui.setState(Object.assign({}, ui.state, {
    board: promoBoard,
    currentSide: Side.WHITE
  }));
  const countBeforePromo = mpCalls.length;
  ui.clickPiece([0, 1]);
  ui.clickPiece([0, 0]);
  assert.equals(mpCalls.length, countBeforePromo);
  assert.deepEquals(ui.state.pendingPromotionMove, { src: [0, 1], dst: [0, 0] });

  ui.setPromotion(PieceType.ROOK);
  assert.deepEquals(mpCalls.slice(-1), [['sendMove', {
    src: [0, 1],
    dst: [0, 0],
    promotion: PieceType.ROOK
  }]]);
  assert.equals(ui.state.pendingOnlineMove, true);

  // Battle animation triggers on authoritative attack update
  const battlePre = makeEmptyBoard([
    new Pawn({ position: [2, 4], side: Side.WHITE }),
    new Knight({ position: [3, 3], side: Side.BLACK })
  ]);
  const battlePost = battlePre.makeMove([2, 4], [3, 3], EngineOutcome.ALWAYS_WIN);
  ui._lastAuthoritativeBoard = null;
  ui.setState(Object.assign({}, ui.state, {
    board: battlePre,
    currentSide: Side.WHITE,
    pendingOnlineMove: false
  }));

  ui.onOnlineBoardUpdate({
    board: battlePost.toJson(),
    src: [2, 4],
    dst: [3, 3]
  });
  assert.notNull(ui.state.battleAnimation);
  ui.clearBattleAnimation();
});

addTest('BoardUi Online PvP: opponent disconnect shows notice and allows finding a new match', () => {
  const { ui, mpCalls } = createFakeBoardUi();

  ui.selectCpuSide(CpuSide.ONLINE);
  ui.onOnlineConnected();
  ui.onOnlineMatchStarted({ playerSide: Side.WHITE });
  ui.onOnlineOpponentLeft({ side: Side.BLACK });

  assert.equals(ui.state.onlineStatus, OnlineStatus.OPPONENT_LEFT);
  assert.equals(ui.state.onlineMessage, 'Opponent disconnected.');

  const rendered = ui.render({}, ui.state);
  const buttons = findVNodes(rendered, (n) => n.type === 'button');
  assert.equals(buttons.some((b) => b.props.children === 'Find New Match'), true);
  assert.equals(buttons.some((b) => b.props.children === 'Back to Local'), true);

  const countBefore = mpCalls.length;
  ui.findNewOnlineMatch();
  assert.equals(ui.state.onlineStatus, OnlineStatus.CONNECTING);
  assert.deepEquals(mpCalls.slice(countBefore), [['connect']]);
});

addTest('BoardUi Online PvP: sacrificing an ally onto the promotion rank triggers promotion choice', () => {
  const { ui, mpCalls } = createFakeBoardUi();
  ui.selectCpuSide(CpuSide.ONLINE);
  ui.onOnlineConnected();
  ui.onOnlineMatchStarted({ playerSide: Side.WHITE });

  const promoSacBoard = makeEmptyBoard([
    new Pawn({ position: [1, 1], side: Side.WHITE, power: 2 }),
    new Knight({ position: [0, 0], side: Side.WHITE, power: 1 }),
    new King({ position: [2, 7], side: Side.WHITE }),
    new King({ position: [2, 0], side: Side.BLACK })
  ]);
  ui.setState(Object.assign({}, ui.state, {
    board: promoSacBoard,
    currentSide: Side.WHITE
  }));

  const countBefore = mpCalls.length;
  ui.clickPiece([1, 1]);
  ui.clickPiece([0, 0]);
  assert.equals(mpCalls.length, countBefore);
  assert.deepEquals(ui.state.pendingPromotionMove, { src: [1, 1], dst: [0, 0] });

  ui.setPromotion(PieceType.KNIGHT);
  assert.deepEquals(mpCalls.slice(-1), [['sendMove', {
    src: [1, 1],
    dst: [0, 0],
    promotion: PieceType.KNIGHT
  }]]);
});
