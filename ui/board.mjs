// jshint esversion: 6


import { html, Component } from '../ui/renderer.mjs';
import { Board, computePieceWinOdds } from '../core/board.mjs';
import {
  GameStatus,
  MoveType,
  PieceType,
  Side
} from '../core/power.common.mjs';
import { RowUi } from '../ui/row.mjs';
import { PromotionUi } from '../ui/promotion.mjs';
import { GameEndedModal } from '../ui/gameEndedModal.mjs';
import { EngineThinkingModal } from '../ui/engineThinkingModal.mjs';
import { HelpModal } from '../ui/helpModal.mjs';
import utils from '../core/utils.mjs';
import { BottomToolbar } from './bottomToolbar.mjs';
import { HistoryStack } from '../ui/historyStack.mjs';
import {
  getInvalidMoveReason,
  getInvalidSelectionReason
} from '../ui/invalidMoveFeedback.mjs';
import {
  BATTLE_FADE_MS,
  BATTLE_VIBRATE_MS,
  BattlePhase,
  detectBattle
} from '../ui/battleAnimation.mjs';
import { getDisplayRows, isBoardFlipped } from './boardOrientation.mjs';
import { CpuSide, resolveSidesForCpuSide } from './sideSelector.mjs';
import { DifficultyLevel, getDifficultyConfig } from './difficultySelector.mjs';
import { OnlineStatus } from '../multiplayer/common.mjs';
import { getStatusBarModel } from './uiHelpers.mjs';
import MultiplayerClient from '../client/matchmakingWorkerClient.mjs';
import EngineClient from '../ai/engineWorkerClient.mjs';


const INVALID_FEEDBACK_DURATION_MS = 2500;

const DEFAULT_STATE = Object.freeze({
  board: new Board(),
  selectedPos: null,
  src: null,
  dst: null,
  showHelp: false,
  resultDismissed: false,
  currentSide: Side.WHITE,
  playerSide: Side.WHITE,
  opponentSide: Side.BLACK,
  cpuSide: CpuSide.BLACK,
  difficulty: DifficultyLevel.HARD,
  invalidFeedback: null,
  invalidPos: null,
  battleAnimation: null,
  onlineStatus: OnlineStatus.IDLE,
  onlineMessage: null,
  pendingOnlineMove: false,
  pendingPromotionMove: null
});


export class BoardUi extends Component {
  constructor(props = {}) {
    super(props);
    this.state = Object.assign({}, DEFAULT_STATE);
    this.history = new HistoryStack(DEFAULT_STATE);
    this._invalidFeedbackTimer = null;
    this._battleAnimationTimer = null;
    this._lastAuthoritativeBoard = null;
    this._onlineActive = false;
    this.engineClient = props.engineClient || EngineClient({
      onEngineMove: (...data) => this.onEngineMove(...data)
    });
    this.multiplayerClient = props.multiplayerClient || null;
  }

  componentWillUnmount() {
    this.clearInvalidFeedbackTimer();
    this.clearBattleAnimation();
    this._disconnectOnline();
  }

  isOnlineMode() {
    return this.cpuSide === CpuSide.ONLINE;
  }

  _getMultiplayerClient() {
    if (!this.multiplayerClient) {
      this.multiplayerClient = MultiplayerClient({
        onConnected: () => this.onOnlineConnected(),
        onDisconnected: () => this.onOnlineDisconnected(),
        onConnectError: (message) => this.onOnlineConnectError(message),
        onMatchStarted: (match) => this.onOnlineMatchStarted(match),
        onBoardUpdate: (update) => this.onOnlineBoardUpdate(update),
        onOpponentLeft: (info) => this.onOnlineOpponentLeft(info)
      });
    }
    return this.multiplayerClient;
  }

  _disconnectOnline() {
    this._onlineActive = false;
    if (this.multiplayerClient) {
      this.multiplayerClient.disconnect();
    }
  }

  _formatOnlineResult(gameStatus) {
    if (gameStatus === GameStatus.DRAW) {
      return 'Draw!';
    }
    if (gameStatus === GameStatus.WHITE_WON) {
      return this.playerSide === Side.WHITE ? 'You won!' : 'You lost.';
    }
    if (gameStatus === GameStatus.BLACK_WON) {
      return this.playerSide === Side.BLACK ? 'You won!' : 'You lost.';
    }
    return '';
  }

  startOnlineMatchmaking() {
    this.engineClient.ignoreIncomingMove();
    this.clearInvalidFeedbackTimer();
    this.clearBattleAnimation();
    this._lastAuthoritativeBoard = null;
    this._onlineActive = true;

    const newBoard = new Board();
    const initialState = Object.assign({}, DEFAULT_STATE, {
      board: newBoard,
      difficulty: this.difficulty,
      cpuSide: CpuSide.ONLINE,
      playerSide: Side.WHITE,
      opponentSide: Side.BLACK,
      currentSide: Side.WHITE,
      onlineStatus: OnlineStatus.CONNECTING,
      onlineMessage: 'Connecting to server...',
      pendingOnlineMove: false,
      pendingPromotionMove: null
    });
    this.history.reset(initialState);
    this.updateState(initialState);

    try {
      this._getMultiplayerClient().connect();
    } catch (e) {
      this.updateState({
        onlineStatus: OnlineStatus.ERROR,
        onlineMessage: e && e.message ? e.message : 'Unable to connect to matchmaking server.'
      });
    }
  }

  findNewOnlineMatch() {
    this.startOnlineMatchmaking();
  }

  leaveOnlineMode() {
    this.selectCpuSide(CpuSide.BLACK);
  }

  onOnlineConnected() {
    if (!this._onlineActive || !this.isOnlineMode() ||
        this.state.onlineStatus !== OnlineStatus.CONNECTING) {
      return;
    }
    this.updateState({
      onlineStatus: OnlineStatus.SEARCHING,
      onlineMessage: 'Searching for opponent...'
    });
    this._getMultiplayerClient().findMatch();
  }

  onOnlineConnectError(message) {
    if (!this._onlineActive || !this.isOnlineMode()) {
      return;
    }
    this.clearBattleAnimation();
    this._lastAuthoritativeBoard = null;
    this.updateState({
      onlineStatus: OnlineStatus.ERROR,
      onlineMessage: message || 'Unable to connect to matchmaking server.',
      pendingOnlineMove: false,
      pendingPromotionMove: null
    });
  }

  onOnlineDisconnected() {
    if (!this._onlineActive || !this.isOnlineMode()) {
      return;
    }
    if (this.state.onlineStatus === OnlineStatus.OPPONENT_LEFT ||
        this.state.onlineStatus === OnlineStatus.ERROR ||
        this.board.gameStatus !== GameStatus.IN_PROGRESS) {
      return;
    }
    this.clearBattleAnimation();
    this._lastAuthoritativeBoard = null;
    this.updateState({
      onlineStatus: OnlineStatus.DISCONNECTED,
      onlineMessage: 'Disconnected from server.',
      pendingOnlineMove: false,
      pendingPromotionMove: null
    });
  }

  onOnlineMatchStarted(match) {
    if (!this._onlineActive || !this.isOnlineMode() ||
        (this.state.onlineStatus !== OnlineStatus.SEARCHING &&
         this.state.onlineStatus !== OnlineStatus.CONNECTING)) {
      return;
    }
    const { playerSide } = match || {};
    if (playerSide !== Side.WHITE && playerSide !== Side.BLACK) {
      return;
    }
    this.clearInvalidFeedbackTimer();
    this.clearBattleAnimation();
    this._lastAuthoritativeBoard = null;

    const opponentSide = playerSide === Side.WHITE ? Side.BLACK : Side.WHITE;
    const nextState = Object.assign({}, DEFAULT_STATE, {
      board: new Board(),
      difficulty: this.difficulty,
      cpuSide: CpuSide.ONLINE,
      playerSide,
      opponentSide,
      currentSide: Side.WHITE,
      onlineStatus: OnlineStatus.PLAYING,
      onlineMessage: null,
      pendingOnlineMove: false,
      pendingPromotionMove: null
    });
    this.history.reset(nextState);
    this.updateState(nextState);
  }

  onOnlineBoardUpdate(data) {
    if (!this._onlineActive || !this.isOnlineMode() ||
        this.state.onlineStatus !== OnlineStatus.PLAYING ||
        !data ||
        !data.board) {
      return;
    }

    this.clearInvalidFeedbackTimer();
    const updatedBoard = Board.fromJson(data.board);
    const { src = null, dst = null, resign = false, resignedSide = null } = data;
    const comparisonBoard = this._lastAuthoritativeBoard || this.board;
    this._lastAuthoritativeBoard = null;

    const onlineMessage = resign
      ? (resignedSide === this.playerSide ? 'You resigned.' : 'Opponent resigned.')
      : (updatedBoard.gameStatus !== GameStatus.IN_PROGRESS
        ? this._formatOnlineResult(updatedBoard.gameStatus)
        : null);

    const nextState = {
      board: updatedBoard,
      selectedPos: null,
      src,
      dst,
      currentSide: updatedBoard.sideToMove,
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null,
      pendingOnlineMove: false,
      pendingPromotionMove: null,
      onlineMessage
    };

    const battle = (!resign && src && dst)
      ? detectBattle(comparisonBoard, updatedBoard, src, dst)
      : null;

    if (battle !== null) {
      this.runBattleAnimation(battle, () => this.updateState(nextState));
    } else {
      this.updateState(nextState);
    }
  }

  onOnlineOpponentLeft() {
    if (!this._onlineActive || !this.isOnlineMode() ||
        this.state.onlineStatus !== OnlineStatus.PLAYING ||
        this.board.gameStatus !== GameStatus.IN_PROGRESS) {
      return;
    }
    this.clearInvalidFeedbackTimer();
    this.clearBattleAnimation();
    this._lastAuthoritativeBoard = null;
    this.updateState({
      onlineStatus: OnlineStatus.OPPONENT_LEFT,
      onlineMessage: 'Opponent disconnected.',
      pendingOnlineMove: false,
      pendingPromotionMove: null,
      selectedPos: null,
      battleAnimation: null
    });
  }

  get playerSide() {
    return this.state.playerSide;
  }

  get opponentSide() {
    return this.state.opponentSide;
  }

  get cpuSide() {
    return this.state.cpuSide;
  }

  get difficulty() {
    return this.state.difficulty;
  }

  get showHelp() {
    return this.state.showHelp;
  }

  get currentSide() {
    return this.state.currentSide;
  }

  get src() {
    return this.state.src;
  }

  get dst() {
    return this.state.dst;
  }

  get board() {
    return this.state.board;
  }

  get selectedPos() {
    return this.state.selectedPos;
  }

  get stateStack() {
    return this.history.stateStack;
  }

  get redoStack() {
    return this.history.redoStack;
  }

  get canUndo() {
    return this.history.canUndo;
  }

  get canRedo() {
    return this.history.canRedo;
  }

  updateState(update) {
    this.setState(
      Object.assign({}, this.state, update));
  }

  clearInvalidFeedbackTimer() {
    if (this._invalidFeedbackTimer !== null) {
      clearTimeout(this._invalidFeedbackTimer);
      this._invalidFeedbackTimer = null;
    }
  }

  clearBattleAnimation() {
    if (this._battleAnimationTimer !== null) {
      clearTimeout(this._battleAnimationTimer);
      this._battleAnimationTimer = null;
    }
  }

  runBattleAnimation(battle, onComplete) {
    this.clearBattleAnimation();
    this.updateState({
      selectedPos: null,
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: Object.assign({}, battle, {
        phase: BattlePhase.VIBRATING
      })
    });
    this._battleAnimationTimer = setTimeout(() => {
      this._battleAnimationTimer = null;
      this.updateState({
        battleAnimation: Object.assign({}, battle, {
          phase: BattlePhase.FADING
        })
      });
      this._battleAnimationTimer = setTimeout(() => {
        this._battleAnimationTimer = null;
        onComplete();
      }, BATTLE_FADE_MS);
    }, BATTLE_VIBRATE_MS);
  }

  clearInvalidFeedback() {
    this.clearInvalidFeedbackTimer();
    if (this.state.invalidFeedback !== null || this.state.invalidPos !== null) {
      this.updateState({ invalidFeedback: null, invalidPos: null });
    }
  }

  showInvalidFeedback(message, pos) {
    this.clearInvalidFeedbackTimer();
    this.updateState({
      invalidFeedback: message,
      invalidPos: pos
    });
    this._invalidFeedbackTimer = setTimeout(() => {
      this._invalidFeedbackTimer = null;
      this.updateState({
        invalidFeedback: null,
        invalidPos: null
      });
    }, INVALID_FEEDBACK_DURATION_MS);
  }

  _startNewGame(sides = resolveSidesForCpuSide(this.cpuSide)) {
    this.clearInvalidFeedbackTimer();
    this.clearBattleAnimation();
    const newBoard = new Board();
    const initialState = Object.assign(
      {},
      DEFAULT_STATE,
      { board: newBoard, difficulty: this.difficulty },
      sides
    );
    this.history.reset(initialState);
    this.updateState(initialState);
    if (sides.opponentSide === Side.WHITE) {
      this.opponentMove(newBoard, Side.WHITE);
    }
  }

  resetState() {
    if (this.isOnlineMode()) {
      this.startOnlineMatchmaking();
      return;
    }
    this.engineClient.ignoreIncomingMove();
    this._startNewGame(resolveSidesForCpuSide(this.cpuSide));
  }

  selectCpuSide(cpuSide) {
    if (cpuSide === CpuSide.ONLINE) {
      this.startOnlineMatchmaking();
      return;
    }
    this._disconnectOnline();
    this._lastAuthoritativeBoard = null;
    const sides = resolveSidesForCpuSide(cpuSide);
    this.engineClient.ignoreIncomingMove();
    if (sides.cpuSide !== CpuSide.NONE) {
      const { maxDepth, timeLimitMillis } = getDifficultyConfig(this.difficulty);
      this.engineClient.configure({
        side: sides.cpuSide,
        maxDepth,
        timeLimitMillis
      });
    }
    this._startNewGame(sides);
  }

  selectDifficulty(level) {
    if (this.isOnlineMode()) {
      const config = getDifficultyConfig(level);
      this.updateState({ difficulty: config.id });
      this.engineClient.configure({
        maxDepth: config.maxDepth,
        timeLimitMillis: config.timeLimitMillis
      });
      return;
    }
    const config = getDifficultyConfig(level);
    this.updateState({ difficulty: config.id });
    this.engineClient.configure({
      maxDepth: config.maxDepth,
      timeLimitMillis: config.timeLimitMillis
    });
    if (this.opponentSide !== null &&
      this.state.battleAnimation === null &&
      this.board.gameStatus === GameStatus.IN_PROGRESS &&
      !this.board.pendingPromotion &&
      this.currentSide === this.opponentSide) {
      this.opponentMove(this.board, this.opponentSide);
    }
  }

  pushState(undoState) {
    this.history.push(undoState);
  }

  _isOpponentTurn(state) {
    return state.board.gameStatus === GameStatus.IN_PROGRESS &&
      !state.board.pendingPromotion &&
      state.currentSide === this.opponentSide;
  }

  undoLastMove() {
    if (this.isOnlineMode()) {
      return;
    }
    this.clearInvalidFeedbackTimer();
    this.clearBattleAnimation();
    const cleanCurrentState = Object.assign({}, this.state, {
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null,
      resultDismissed: false
    });
    const oldState = this.history.undo(
      cleanCurrentState,
      (state) => this._isOpponentTurn(state)
    );
    if (oldState === null) {
      utils.log('No more moves to undo.');
      if (this.state.invalidFeedback !== null ||
        this.state.invalidPos !== null ||
        this.state.battleAnimation !== null) {
        this.updateState({
          invalidFeedback: null,
          invalidPos: null,
          battleAnimation: null
        });
      }
      return;
    }

    this.engineClient.ignoreIncomingMove();
    const nextState = Object.assign({}, oldState, {
      difficulty: this.difficulty,
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null,
      resultDismissed: false
    });
    this.setState(nextState);
    if (this.opponentSide !== null && this._isOpponentTurn(nextState)) {
      this.opponentMove(nextState.board, this.opponentSide);
    }
  }

  redoLastMove() {
    if (this.isOnlineMode()) {
      return;
    }
    this.clearInvalidFeedbackTimer();
    this.clearBattleAnimation();
    const cleanCurrentState = Object.assign({}, this.state, {
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null,
      resultDismissed: false
    });
    const restored = this.history.redo(cleanCurrentState);
    if (restored === null) {
      utils.log('No more moves to redo.');
      if (this.state.invalidFeedback !== null ||
        this.state.invalidPos !== null ||
        this.state.battleAnimation !== null) {
        this.updateState({
          invalidFeedback: null,
          invalidPos: null,
          battleAnimation: null
        });
      }
      return;
    }

    this.engineClient.ignoreIncomingMove();
    const nextState = Object.assign({}, restored, {
      difficulty: this.difficulty,
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null,
      resultDismissed: false
    });
    this.setState(nextState);
    if (this.opponentSide !== null && this._isOpponentTurn(nextState)) {
      this.opponentMove(nextState.board, this.opponentSide);
    }
  }

  getNextSide() {
    return this.currentSide === Side.WHITE ? Side.BLACK : Side.WHITE;
  }

  clickPiece(position = []) {
    if (this.isOnlineMode() &&
      (this.state.onlineStatus !== OnlineStatus.PLAYING ||
       this.state.pendingOnlineMove ||
       this.state.pendingPromotionMove !== null)) {
      return;
    }

    if (this.state.battleAnimation !== null ||
      this.board.pendingPromotion ||
      this.board.gameStatus !== GameStatus.IN_PROGRESS) {
      // Can't move piece during a battle animation, until the promotion piece
      // is selected, or if the game ended.
      return;
    }

    if (this.currentSide === this.opponentSide) {
      // Can't move the opponent's pieces
      return;
    }

    if (this.selectedPos === null) {
      this.markSelectedPiece(position);
    } else {
      this.movePiece(position);
    }
  }

  markSelectedPiece(selectedPos = []) {
    const [x, y] = selectedPos;

    if (this.board.containsPieceAt(x, y)) {
      const selPiece = this.board.getPieceAt(x, y);
      if (selPiece.side === this.currentSide) {
        this.clearInvalidFeedbackTimer();
        this.updateState({
          selectedPos,
          invalidFeedback: null,
          invalidPos: null
        });
      } else {
        const reason = getInvalidSelectionReason(
          this.board,
          selectedPos,
          this.currentSide
        );
        if (reason !== null) {
          this.showInvalidFeedback(reason, selectedPos);
        }
      }
    } else {
      this.clearInvalidFeedback();
    }
  }

  movePiece(targetPosition = []) {
    if (targetPosition[0] === this.selectedPos[0] &&
      targetPosition[1] === this.selectedPos[1]) {
      // They clicked the same square, let's unselect the piece.
      this.clearInvalidFeedbackTimer();
      this.updateState({
        selectedPos: null,
        invalidFeedback: null,
        invalidPos: null
      });
      return;
    }

    const prevBoard = this.board;
    const srcPos = this.selectedPos;
    const newBoard = prevBoard.makeMove(srcPos, targetPosition);
    if (newBoard === prevBoard) {
      // the board did not change, this means the destination move
      // is invalid, provide user feedback.
      const reason = getInvalidMoveReason(
        prevBoard,
        srcPos,
        targetPosition
      ) || 'Invalid move.';
      this.showInvalidFeedback(reason, targetPosition);
      return;
    }

    this.clearInvalidFeedbackTimer();

    if (this.isOnlineMode()) {
      const srcPiece = prevBoard.getPieceAt(srcPos[0], srcPos[1]);
      const moveType = srcPiece.computeMoveType(prevBoard, targetPosition[0], targetPosition[1]);
      this._lastAuthoritativeBoard = prevBoard;

      if (moveType === MoveType.PROMOTION) {
        this.updateState({
          board: newBoard,
          selectedPos: null,
          src: srcPos,
          dst: targetPosition,
          invalidFeedback: null,
          invalidPos: null,
          pendingPromotionMove: { src: srcPos, dst: targetPosition }
        });
        return;
      }

      if (moveType === MoveType.PROMOTION_ATTACK) {
        this.updateState({
          selectedPos: null,
          invalidFeedback: null,
          invalidPos: null,
          pendingPromotionMove: { src: srcPos, dst: targetPosition }
        });
        return;
      }

      if (moveType === MoveType.ATTACK || moveType === MoveType.EN_PASSANT_ATTACK) {
        this.updateState({
          selectedPos: null,
          invalidFeedback: null,
          invalidPos: null,
          pendingOnlineMove: true
        });
      } else {
        this.updateState({
          board: newBoard,
          selectedPos: null,
          src: srcPos,
          dst: targetPosition,
          invalidFeedback: null,
          invalidPos: null,
          pendingOnlineMove: true
        });
      }

      this._getMultiplayerClient().sendMove({ src: srcPos, dst: targetPosition });
      return;
    }

    const prevStateSnapshot = Object.assign({}, this.state, {
      selectedPos: null,
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null,
      resultDismissed: false
    });
    const nextState = {
      board: newBoard,
      selectedPos: null,
      src: srcPos,
      dst: targetPosition,
      currentSide: this.getNextSide(),
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null,
      resultDismissed: false
    };
    const commitMove = () => {
      this.pushState(prevStateSnapshot);
      this.updateState(nextState);
      if (newBoard.gameStatus === GameStatus.IN_PROGRESS &&
        !newBoard.pendingPromotion &&
        this.opponentSide !== null) {
        this.opponentMove(newBoard, this.opponentSide);
      }
    };

    const battle = detectBattle(prevBoard, newBoard, srcPos, targetPosition);
    if (battle !== null) {
      this.runBattleAnimation(battle, commitMove);
    } else {
      commitMove();
    }
  }

  onEngineMove(move) {
    if (!move || !move.src || !move.dst) {
      return;
    }
    this.onOpponentMove(this.genEngineMoveBoard(move), move);
  }

  // TODO: Receive a board from the engineClient, instead of
  //       source and destination.
  genEngineMoveBoard({ src, dst }) {
    const newBoard = this.board.makeMove(src, dst);
    if (newBoard.pendingPromotion) {
      // TODO: Don't assume AI wants a rook.
      return newBoard.setPromotion(PieceType.ROOK);
    }

    return newBoard;
  }

  /**
   * Method to handle an opponent's move, regardless of source (AI or Multiplayer).
   * @param newBoard The new board to render for the user.
   * @param move The move the opponent did. { [x1, y1], [x2, y2] }
   */
  onOpponentMove(newBoard, { src, dst }) {
    this.clearInvalidFeedbackTimer();
    const prevBoard = this.board;
    const prevStateSnapshot = Object.assign({}, this.state, {
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null,
      resultDismissed: false
    });
    const nextState = {
      board: newBoard,
      selectedPos: null,
      src: src,
      dst: dst,
      currentSide: this.playerSide,
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null,
      resultDismissed: false
    };
    const commitMove = () => {
      this.pushState(prevStateSnapshot);
      this.updateState(nextState);
    };

    const battle = detectBattle(prevBoard, newBoard, src, dst);
    if (battle !== null) {
      this.runBattleAnimation(battle, commitMove);
    } else {
      commitMove();
    }
  }

  opponentMove(board = this.board, side = this.opponentSide) {
    if (side === null || this.isOnlineMode()) {
      return;
    }
    this.engineClient.makeMove(board, side);
  }

  setPromotion(type = PieceType.ROOK) {
    this.clearInvalidFeedbackTimer();
    if (this.isOnlineMode()) {
      if (this.state.onlineStatus !== OnlineStatus.PLAYING ||
          this.state.pendingOnlineMove ||
          !this.state.pendingPromotionMove) {
        return;
      }
      const { src, dst } = this.state.pendingPromotionMove;
      this.updateState({
        pendingPromotionMove: null,
        pendingOnlineMove: true,
        invalidFeedback: null,
        invalidPos: null
      });
      this._getMultiplayerClient().sendMove({ src, dst, promotion: type });
      return;
    }
    const promotedBoard = this.board.setPromotion(type);
    this.history.clearRedo();
    this.updateState({
      board: promotedBoard,
      invalidFeedback: null,
      invalidPos: null
    });
    this.opponentMove(promotedBoard, this.opponentSide);
  }

  toggleHelpMessage() {
    this.updateState({ showHelp: !this.showHelp });
  }

  dismissResultModal() {
    this.updateState({ resultDismissed: true });
  }

  resignGame() {
    if (this.board.gameStatus !== GameStatus.IN_PROGRESS) {
      return;
    }

    if (this.isOnlineMode()) {
      if (this.state.onlineStatus !== OnlineStatus.PLAYING) {
        return;
      }
      this.clearInvalidFeedbackTimer();
      this._getMultiplayerClient().resign();
      return;
    }

    this.clearInvalidFeedbackTimer();
    this.clearBattleAnimation();

    const resigningSide = this.opponentSide === null ?
      this.currentSide : this.playerSide;
    const winner = resigningSide === Side.WHITE ?
      GameStatus.BLACK_WON : GameStatus.WHITE_WON;

    this.engineClient.ignoreIncomingMove();
    const newBoard = this.board.copy({ gameStatus: winner });
    this.history.clearRedo();
    this.updateState({
      board: newBoard,
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null,
      resultDismissed: false
    });
  }

  render(
    { },
    {
      board,
      selectedPos = [],
      src = [],
      dst = [],
      currentSide = Side.WHITE,
      showHelp = false,
      resultDismissed = false,
      playerSide = Side.WHITE,
      opponentSide = Side.BLACK,
      cpuSide = CpuSide.BLACK,
      difficulty = DifficultyLevel.HARD,
      invalidFeedback = null,
      invalidPos = null,
      battleAnimation = null,
      onlineStatus = OnlineStatus.IDLE,
      onlineMessage = null,
      pendingOnlineMove = false,
      pendingPromotionMove = null
    }) {

    const isValidMovePositionFn = (x2, y2) => {
      if (selectedPos === null) {
        return false;
      }

      const [x1, y1] = selectedPos;
      const selPiece = board.getPieceAt(x1, y1);
      return MoveType.INVALID !== selPiece.computeMoveType(board, x2, y2);
    };

    const oddsForPieceFn = (x2, y2) => {
      if (selectedPos === null) {
        return 0.0;
      }

      if (!isValidMovePositionFn(x2, y2)) {
        return 0.0;
      }

      if (!board.containsPieceAt(x2, y2)) {
        return 0.0;
      }

      const [x1, y1] = selectedPos;
      const attacker = board.getPieceAt(x1, y1);
      const defender = board.getPieceAt(x2, y2);

      if (attacker.isAlly(defender)) {
        return 0.0;
      }

      return computePieceWinOdds(attacker, defender);
    };

    const flipped = isBoardFlipped(playerSide);
    const displayRows = getDisplayRows(board.getRows(), flipped);
    const rows = displayRows.map(({ row = [], y = 0 }, rowIndex) =>
      html`
<${RowUi} key=${y}
          y=${y}
          row=${row}
          flipped=${flipped}
          isTopRow=${rowIndex === 0}
          onClickPiece=${(pos = []) => this.clickPiece(pos)}
          isValidMovePositionFn=${isValidMovePositionFn}
          oddsForPieceFn=${oddsForPieceFn}
          selectedPos=${selectedPos}
          markedSrc=${src}
          markedDst=${dst}
          invalidPos=${invalidPos}
          battleAnimation=${battleAnimation} />`);

    const isOnline = cpuSide === CpuSide.ONLINE;
    const showPromotion = isOnline
      ? (onlineStatus === OnlineStatus.PLAYING &&
          board.gameStatus === GameStatus.IN_PROGRESS &&
          !pendingOnlineMove &&
          (board.pendingPromotion || pendingPromotionMove !== null))
      : board.pendingPromotion;

    const statusModel = getStatusBarModel({
      gameStatus: board.gameStatus,
      currentSide,
      playerSide,
      opponentSide,
      pendingPromotion: Boolean(showPromotion),
      isBattleAnimating: battleAnimation !== null,
      isOnline,
      onlineStatus,
      pendingOnlineMove,
      onlineMessage
    });

    const statusIndicator = statusModel.isThinking
      ? html`<span class='status-spinner' aria-hidden='true'></span>`
      : html`<span
          class=${`status-turn-dot ${statusModel.side === Side.WHITE ? 'side-white' : (statusModel.side === Side.BLACK ? 'side-black' : 'side-draw')}`}
          aria-hidden='true'></span>`;

    const thinkingOverlay = (!isOnline && statusModel.isThinking)
      ? html`<${EngineThinkingModal} />`
      : null;

    const feedbackBanner = invalidFeedback
      ? html`<div class='invalid-move-banner' role='alert'>${invalidFeedback}</div>`
      : null;

    let onlineStatusBar = null;
    if (isOnline) {
      if (onlineStatus === OnlineStatus.OPPONENT_LEFT ||
          onlineStatus === OnlineStatus.DISCONNECTED ||
          onlineStatus === OnlineStatus.ERROR ||
          board.gameStatus !== GameStatus.IN_PROGRESS) {
        const message = onlineMessage || this._formatOnlineResult(board.gameStatus);
        onlineStatusBar = html`
<div class='online-status-bar' role='status'>
  <div class='invalid-move-banner'>${message}</div>
  <div class='online-actions'>
    <button class='btn' type='button' onClick=${() => this.findNewOnlineMatch()}>Find New Match</button>
    <button class='btn' type='button' onClick=${() => this.leaveOnlineMode()}>Back to Local</button>
  </div>
</div>`;
      } else if (onlineStatus === OnlineStatus.PLAYING) {
        const sideLabel = playerSide === Side.WHITE ? 'White' : 'Black';
        const isWaiting = pendingOnlineMove || currentSide !== playerSide;
        const turnLabel = pendingOnlineMove
          ? 'Sending move...'
          : (currentSide === playerSide ? 'Your turn' : "Opponent's turn");
        onlineStatusBar = html`
<div class='online-status-bar' role='status'>
  <div class='online-status-text'>Playing as ${sideLabel} — ${turnLabel}</div>
  ${isWaiting
    ? html`<div class='online-waiting-indicator' aria-label='Waiting for opponent'><span class='online-spinner' aria-hidden='true'></span></div>`
    : null}
</div>`;
      }
    }

    let boardUi = html`
<div class='game-shell'>
  <div class=${`status-bar status-${statusModel.tone}`} role='status' aria-live='polite'>
    <div class='status-bar-main'>
      ${statusIndicator}
      <span class='status-label'>${statusModel.label}</span>
    </div>
    <span class='status-meta'>${statusModel.meta}</span>
  </div>
  <div class='board-stage'>
    <div class='board-container'>
      <table class='power-table' aria-label='Power game board'>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${thinkingOverlay}
  </div>
  <div class='invalid-move-banner-container'>
    ${feedbackBanner}
  </div>
  ${onlineStatusBar}
  <${BottomToolbar}
      resetGame=${() => this.resetState()}
      undoLastMove=${() => this.undoLastMove()}
      redoLastMove=${() => this.redoLastMove()}
      canUndo=${!isOnline && this.canUndo}
      undoDisabled=${isOnline}
      canRedo=${!isOnline && this.canRedo}
      resignGame=${() => this.resignGame()}
      canResign=${board.gameStatus === GameStatus.IN_PROGRESS && (!isOnline || onlineStatus === OnlineStatus.PLAYING)}
      toggleHelp=${() => this.toggleHelpMessage()}
      cpuSide=${cpuSide}
      onCpuSideChange=${(side) => this.selectCpuSide(side)}
      difficulty=${difficulty}
      onDifficultyChange=${(level) => this.selectDifficulty(level)}
  />
</div>`;

    if (showHelp === true) {
      boardUi = html`
${boardUi}
<${HelpModal} onClose=${() => this.toggleHelpMessage()} />
`;
    } else if (isOnline &&
      (onlineStatus === OnlineStatus.CONNECTING || onlineStatus === OnlineStatus.SEARCHING)) {
      boardUi = html`
${boardUi}
<div class='modal-backdrop'>
  <div class='modal online-wait-modal' role='dialog' aria-modal='true' aria-label='Matchmaking status'>
    <div class='online-status-text'>${onlineMessage || 'Searching for opponent...'}</div>
    <div class='online-waiting-indicator' aria-hidden='true'><span class='online-spinner'></span></div>
    <button class='btn' type='button' onClick=${() => this.leaveOnlineMode()}>Cancel</button>
  </div>
</div>`;
    } else if (board.gameStatus !== GameStatus.IN_PROGRESS && !resultDismissed) {
      boardUi = html`${boardUi}
<${GameEndedModal}
  gameStatus=${board.gameStatus}
  onReset=${() => isOnline ? this.findNewOnlineMatch() : this.resetState()}
  onClose=${() => this.dismissResultModal()}
/>`;
    } else if (showPromotion) {
      boardUi = html`
${boardUi}
<${PromotionUi}
  side=${isOnline ? playerSide : this.getNextSide()}
  onClick=${(type) => this.setPromotion(type)}
/>`;
    }

    return boardUi;
  }
}
