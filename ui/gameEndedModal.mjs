// jshint esversion: 6

import {html, Component} from '../ui/renderer.mjs';
import {GameStatus} from '../core/power.common.mjs';


export class GameEndedModal extends Component {
  render({
    gameStatus = GameStatus.WHITE_WON,
    onReset = null,
    onClose = null
  }, { }) {
    let message = '';
    if (gameStatus === GameStatus.WHITE_WON) {
      message = '♔ White won!';
    } else if (gameStatus === GameStatus.BLACK_WON) {
      message = '♚ Black won!';
    } else if (gameStatus === GameStatus.DRAW) {
      message = 'Draw!';
    } else {
      throw `Invalid game status for modal: ${gameStatus}`;
    }

    const handleBackdropClick = () => {
      if (typeof onClose === 'function') {
        onClose();
      }
    };

    const actions = [];
    if (typeof onReset === 'function') {
      actions.push(html`<button
        type='button'
        class='btn btn-primary'
        onClick=${onReset}>New game</button>`);
    }
    if (typeof onClose === 'function') {
      actions.push(html`<button
        type='button'
        class='btn'
        onClick=${onClose}>View board</button>`);
    }

    return html`
<div class='modal-backdrop' onClick=${handleBackdropClick}>
  <div
    class='modal game-result'
    role='dialog'
    aria-modal='true'
    aria-label='Game result'
    onClick=${(event) => event.stopPropagation()}>
    <p class='game-result-message'>${message}</p>
    ${actions.length > 0 ? html`<div class='game-result-actions'>${actions}</div>` : null}
  </div>
</div>`;
  }
}
