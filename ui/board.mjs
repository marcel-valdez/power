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
import MultiplayerClient from '../client/matchmakingWorkerClient.mjs';
import EngineClient from '../ai/engineWorkerClient.mjs';


const INVALID_FEEDBACK_DURATION_MS = 2500;

const DEFAULT_STATE = Object.freeze({
  board: new Board(),
  selectedPos: null,
  src: null,
  dst: null,
  showHelp: false,
  currentSide: Side.WHITE,
  playerSide: Side.WHITE,
  opponentSide: Side.BLACK,
  cpuSide: CpuSide.BLACK,
  difficulty: DifficultyLevel.HARD,
  invalidFeedback: null,
  invalidPos: null,
  battleAnimation: null
});


const multiplayerClient = MultiplayerClient({
  onConnected: () => {
    console.log('onConnected');
  },
  onDisconnected: () => {
    console.log('onDisconnected');
  },
  onMatchStarted: () => {
    console.log('onMatchStarted');
  },
  onBoardUpdate: () => {
    // For promotions without attack, sacrifices and position movements
    // We should update locally and then when we receive the state from
    // the server we simply update, but rendering should look exactly the same.
    console.log('onBoardUpdate');
  }
});


export class BoardUi extends Component {
  constructor() {
    super();
    this.state = Object.assign({}, DEFAULT_STATE);
    this.history = new HistoryStack(DEFAULT_STATE);
    this._invalidFeedbackTimer = null;
    this._battleAnimationTimer = null;
    this.engineClient = EngineClient({
      onEngineMove: (...data) => this.onEngineMove(...data)
    });
  }

  componentWillUnmount() {
    this.clearInvalidFeedbackTimer();
    this.clearBattleAnimation();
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
    this.engineClient.ignoreIncomingMove();
    this._startNewGame(resolveSidesForCpuSide(this.cpuSide));
  }

  selectCpuSide(cpuSide) {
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
    this.clearInvalidFeedbackTimer();
    this.clearBattleAnimation();
    const cleanCurrentState = Object.assign({}, this.state, {
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null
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
      battleAnimation: null
    });
    this.setState(nextState);
    if (this.opponentSide !== null && this._isOpponentTurn(nextState)) {
      this.opponentMove(nextState.board, this.opponentSide);
    }
  }

  redoLastMove() {
    this.clearInvalidFeedbackTimer();
    this.clearBattleAnimation();
    const cleanCurrentState = Object.assign({}, this.state, {
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null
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
      battleAnimation: null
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

    // [pvp] TODO: Instead of this, send the move through the client
    //             unless there is a pending promotion, then we do it
    //             locally and once the promotion has been selected,
    //             we issue the move to the server.
    const prevStateSnapshot = Object.assign({}, this.state, {
      selectedPos: null,
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null
    });
    const nextState = {
      board: newBoard,
      selectedPos: null,
      src: srcPos,
      dst: targetPosition,
      currentSide: this.getNextSide(),
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null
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
      battleAnimation: null
    });
    const nextState = {
      board: newBoard,
      selectedPos: null,
      src: src,
      dst: dst,
      currentSide: this.playerSide,
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null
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
    if (side === null) {
      return;
    }
    // [pvp] TODO: Select engine or matchmaking client depending
    //             on current state.
    this.engineClient.makeMove(board, side);
  }

  setPromotion(type = PieceType.ROOK) {
    this.clearInvalidFeedbackTimer();
    const promotedBoard = this.board.setPromotion(type);
    // [pvp] TODO: If we're in PvP mode, we should send the
    // promotion decision and wait for an update.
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

  resignGame() {
    if (this.board.gameStatus !== GameStatus.IN_PROGRESS) {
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
    // [pvp] TODO: If we're in PvP mode, we should send a signal
    // and update the board only if we get a board update back
    this.history.clearRedo();
    this.updateState({
      board: newBoard,
      invalidFeedback: null,
      invalidPos: null,
      battleAnimation: null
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
      playerSide = Side.WHITE,
      opponentSide = Side.BLACK,
      cpuSide = CpuSide.BLACK,
      difficulty = DifficultyLevel.HARD,
      invalidFeedback = null,
      invalidPos = null,
      battleAnimation = null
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
    const rows = getDisplayRows(board.getRows(), flipped)
      .map(({ row = [], y = 0 }) =>
        html`
<${RowUi} key=${y}
          y=${y}
          row=${row}
          flipped=${flipped}
          onClickPiece=${(pos = []) => this.clickPiece(pos)}
          isValidMovePositionFn=${isValidMovePositionFn}
          oddsForPieceFn=${oddsForPieceFn}
          selectedPos=${selectedPos}
          markedSrc=${src}
          markedDst=${dst}
          invalidPos=${invalidPos}
          battleAnimation=${battleAnimation} />`);

          // [pvp] TODO: The undo button should be disabled or the
          // undoLastMove method should do nothing when playing against
          // another person.
    const feedbackBanner = invalidFeedback
      ? html`<div class='invalid-move-banner' role='alert'>${invalidFeedback}</div>`
      : null;

    let boardUi = html`
<div class='board-container'>
  <table class='power-table'>${rows}</table>
</div>
<div class='invalid-move-banner-container'>
  ${feedbackBanner}
</div>
<${BottomToolbar}
    resetGame=${() => this.resetState()}
    undoLastMove=${() => this.undoLastMove()}
    redoLastMove=${() => this.redoLastMove()}
    canRedo=${this.canRedo}
    resignGame=${() => this.resignGame()}
    toggleHelp=${() => this.toggleHelpMessage()}
    cpuSide=${cpuSide}
    onCpuSideChange=${(side) => this.selectCpuSide(side)}
    difficulty=${difficulty}
    onDifficultyChange=${(level) => this.selectDifficulty(level)}
/>`;

    if (showHelp === true) {
      boardUi = html`
${boardUi}
<${HelpModal} onClick${() => this.toggleHelpMessage()}/>
`;
    } else if (board.gameStatus !== GameStatus.IN_PROGRESS) {
      boardUi = html`${boardUi}
<${GameEndedModal} gameStatus=${board.gameStatus} />`;
    } else if (board.pendingPromotion) {
      boardUi = html`
${boardUi}
<${PromotionUi}
  side=${this.getNextSide()}
  onClick=${(type) => this.setPromotion(type)}
/>`;
    } else if (currentSide === opponentSide && battleAnimation === null) {
      // [pvp] TODO: Rename the modal to WaitForMoveModal and parameterize
      //             the message displayed to the user based on the playing mode.
      boardUi = html`
${boardUi}
<${EngineThinkingModal} />
`;
    }

    return boardUi;
  }
}
