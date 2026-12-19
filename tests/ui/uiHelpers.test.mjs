// jshint esversion: 8

import { addTest, assert } from '../test_framework.mjs';
import { GameStatus, PieceType, Side } from '../../core/power.common.mjs';
import {
  formatPowerBadge,
  formatSideLabel,
  formatWinOddsPercent,
  getOddsTone,
  getSolidPieceGlyph,
  getStatusBarModel
} from '../../ui/uiHelpers.mjs';
import { CellUi } from '../../ui/cell.mjs';
import { GameEndedModal } from '../../ui/gameEndedModal.mjs';
import { HelpModal } from '../../ui/helpModal.mjs';


addTest('formatSideLabel: returns readable labels and empty string for unknown side', () => {
  assert.equals(formatSideLabel(Side.WHITE), 'White');
  assert.equals(formatSideLabel(Side.BLACK), 'Black');
  assert.equals(formatSideLabel(null), '');
});

addTest('getSolidPieceGlyph: returns monochrome glyphs and throws on unknown type', () => {
  assert.equals(getSolidPieceGlyph(PieceType.PAWN), '♟\uFE0E');
  assert.equals(getSolidPieceGlyph(PieceType.KNIGHT), '♞\uFE0E');
  assert.equals(getSolidPieceGlyph(PieceType.ROOK), '♜\uFE0E');
  assert.equals(getSolidPieceGlyph(PieceType.KING), '♚\uFE0E');

  let threw = false;
  try {
    getSolidPieceGlyph('QUEEN');
  } catch (err) {
    threw = true;
  }
  assert.equals(threw, true);
});

addTest('formatPowerBadge: formats positive/negative modifiers and ignores 0 or invalid', () => {
  assert.isNull(formatPowerBadge(0));
  assert.isNull(formatPowerBadge(NaN));
  assert.isNull(formatPowerBadge(Infinity));
  assert.deepEquals(formatPowerBadge(2), { text: '+2', variant: 'strong' });
  assert.deepEquals(formatPowerBadge(-1), { text: '-1', variant: 'weak' });
});

addTest('formatWinOddsPercent and getOddsTone: round cleanly and classify tones', () => {
  assert.isNull(formatWinOddsPercent(0));
  assert.isNull(formatWinOddsPercent(-0.25));
  assert.isNull(formatWinOddsPercent(NaN));

  assert.equals(formatWinOddsPercent(0.5), '50%');
  assert.equals(formatWinOddsPercent(0.75), '75%');
  assert.equals(formatWinOddsPercent(0.875), '87.5%');
  assert.equals(formatWinOddsPercent(0.9375), '93.8%');
  assert.equals(formatWinOddsPercent(0.0625), '6.3%');

  assert.equals(getOddsTone(0.75), 'favorable');
  assert.equals(getOddsTone(0.5), 'even');
  assert.equals(getOddsTone(0.25), 'risky');
});

addTest('getStatusBarModel: handles active turn, thinking, promotion, battle animation, 2P, and endings', () => {
  assert.deepEquals(
    getStatusBarModel({
      gameStatus: GameStatus.IN_PROGRESS,
      currentSide: Side.WHITE,
      playerSide: Side.WHITE,
      opponentSide: Side.BLACK
    }),
    {
      label: 'Your turn',
      side: Side.WHITE,
      tone: 'neutral',
      meta: 'You: White',
      isThinking: false
    }
  );

  assert.deepEquals(
    getStatusBarModel({
      gameStatus: GameStatus.IN_PROGRESS,
      currentSide: Side.BLACK,
      playerSide: Side.WHITE,
      opponentSide: Side.BLACK
    }),
    {
      label: 'Computer is thinking…',
      side: Side.BLACK,
      tone: 'thinking',
      meta: 'You: White',
      isThinking: true
    }
  );

  // During battle animation, do not show thinking indicator yet
  assert.deepEquals(
    getStatusBarModel({
      gameStatus: GameStatus.IN_PROGRESS,
      currentSide: Side.BLACK,
      playerSide: Side.WHITE,
      opponentSide: Side.BLACK,
      isBattleAnimating: true
    }),
    {
      label: 'Black to move',
      side: Side.BLACK,
      tone: 'neutral',
      meta: 'You: White',
      isThinking: false
    }
  );

  // 2-player mode
  assert.deepEquals(
    getStatusBarModel({
      gameStatus: GameStatus.IN_PROGRESS,
      currentSide: Side.BLACK,
      playerSide: Side.WHITE,
      opponentSide: null
    }),
    {
      label: 'Black to move',
      side: Side.BLACK,
      tone: 'neutral',
      meta: '2 players',
      isThinking: false
    }
  );

  // Pending promotion attributes the prompt to the side that just promoted
  assert.deepEquals(
    getStatusBarModel({
      gameStatus: GameStatus.IN_PROGRESS,
      currentSide: Side.BLACK,
      playerSide: Side.WHITE,
      opponentSide: Side.BLACK,
      pendingPromotion: true
    }),
    {
      label: 'White — choose promotion',
      side: Side.WHITE,
      tone: 'promote',
      meta: 'You: White',
      isThinking: false
    }
  );

  // Terminal states
  assert.deepEquals(
    getStatusBarModel({ gameStatus: GameStatus.WHITE_WON }),
    { label: 'White won', side: Side.WHITE, tone: 'win', meta: 'Game over', isThinking: false }
  );
  assert.deepEquals(
    getStatusBarModel({ gameStatus: GameStatus.BLACK_WON }),
    { label: 'Black won', side: Side.BLACK, tone: 'win', meta: 'Game over', isThinking: false }
  );
  assert.deepEquals(
    getStatusBarModel({ gameStatus: GameStatus.DRAW }),
    { label: 'Draw', side: null, tone: 'draw', meta: 'Game over', isThinking: false }
  );
});

addTest('getStatusBarModel: handles Online PvP without showing computer thinking state', () => {
  assert.deepEquals(
    getStatusBarModel({
      gameStatus: GameStatus.IN_PROGRESS,
      currentSide: Side.WHITE,
      playerSide: Side.BLACK,
      opponentSide: Side.WHITE,
      isOnline: true,
      onlineStatus: 'PLAYING'
    }),
    {
      label: "Opponent's turn",
      side: Side.WHITE,
      tone: 'neutral',
      meta: 'Online · You: Black',
      isThinking: false
    }
  );

  assert.deepEquals(
    getStatusBarModel({
      gameStatus: GameStatus.IN_PROGRESS,
      currentSide: Side.BLACK,
      playerSide: Side.BLACK,
      opponentSide: Side.WHITE,
      isOnline: true,
      onlineStatus: 'PLAYING'
    }),
    {
      label: 'Your turn',
      side: Side.BLACK,
      tone: 'neutral',
      meta: 'Online · You: Black',
      isThinking: false
    }
  );

  assert.deepEquals(
    getStatusBarModel({
      gameStatus: GameStatus.IN_PROGRESS,
      currentSide: Side.WHITE,
      playerSide: Side.WHITE,
      opponentSide: Side.BLACK,
      isOnline: true,
      onlineStatus: 'PLAYING',
      pendingOnlineMove: true
    }),
    {
      label: 'Sending move…',
      side: Side.WHITE,
      tone: 'neutral',
      meta: 'Online · You: White',
      isThinking: false
    }
  );

  assert.deepEquals(
    getStatusBarModel({
      gameStatus: GameStatus.IN_PROGRESS,
      currentSide: Side.WHITE,
      playerSide: Side.WHITE,
      opponentSide: Side.BLACK,
      isOnline: true,
      onlineStatus: 'SEARCHING',
      onlineMessage: 'Searching for opponent...'
    }),
    {
      label: 'Searching for opponent...',
      side: null,
      tone: 'neutral',
      meta: 'Online PvP',
      isThinking: false
    }
  );
});

addTest('CellUi: renders non-clipping odds badge and edge-aware hover tooltip classes', () => {
  const cell = new CellUi();
  assert.equals(cell.getOddsBadgeHtmlContent(0), '');
  assert.equals(cell.getTooltipHtmlContent(0), '');

  const badge = cell.getOddsBadgeHtmlContent(0.75);
  assert.equals(badge.props.class, 'battle-odds-badge odds-favorable');
  assert.equals(badge.props.children, '75%');

  const tooltipTopLeft = cell.getTooltipHtmlContent(0.25, {
    isTopRow: true,
    isLeftEdge: true,
    isRightEdge: false
  });
  assert.equals(
    tooltipTopLeft.props.class,
    'battletooltip-container tooltip-below tooltip-left'
  );

  const tooltipRight = cell.getTooltipHtmlContent(0.5, {
    isTopRow: false,
    isLeftEdge: false,
    isRightEdge: true
  });
  assert.equals(
    tooltipRight.props.class,
    'battletooltip-container tooltip-right'
  );
});

addTest('HelpModal: dismisses via backdrop click, close button, and Escape key', () => {
  let closed = 0;
  const onClose = () => { closed += 1; };
  const modal = new HelpModal({ onClose });

  const vnode = modal.render({ onClose }, {});
  assert.equals(vnode.props.class, 'modal-backdrop');
  vnode.props.onClick();
  assert.equals(closed, 1);

  const dialog = vnode.props.children;
  let stopped = false;
  dialog.props.onClick({ stopPropagation: () => { stopped = true; } });
  assert.equals(stopped, true);
  assert.equals(closed, 1);

  const header = dialog.props.children[0];
  const closeBtn = header.props.children[1];
  closeBtn.props.onClick();
  assert.equals(closed, 2);

  // Escape key dismisses; other keys do not
  modal._onKeyDown({ key: 'Enter' });
  assert.equals(closed, 2);
  modal._onKeyDown({ key: 'Escape' });
  assert.equals(closed, 3);
});

addTest('GameEndedModal: renders outcome messages, actions, and rejects invalid status', () => {
  const modal = new GameEndedModal();
  let resetCalls = 0;
  let closeCalls = 0;

  const whiteVNode = modal.render({
    gameStatus: GameStatus.WHITE_WON,
    onReset: () => { resetCalls += 1; },
    onClose: () => { closeCalls += 1; }
  }, {});
  const dialog = whiteVNode.props.children;
  assert.equals(dialog.props.children[0].props.children, '♔ White won!');
  const buttons = dialog.props.children[1].props.children;
  buttons[0].props.onClick();
  buttons[1].props.onClick();
  assert.equals(resetCalls, 1);
  assert.equals(closeCalls, 1);

  const drawVNode = modal.render({ gameStatus: GameStatus.DRAW }, {});
  assert.equals(drawVNode.props.children.props.children[0].props.children, 'Draw!');

  let threw = false;
  try {
    modal.render({ gameStatus: 'BOGUS' }, {});
  } catch (err) {
    threw = true;
  }
  assert.equals(threw, true);
});
