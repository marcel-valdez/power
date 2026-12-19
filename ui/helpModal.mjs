// jshint esversion: 6

import {html, Component} from '../ui/renderer.mjs';

export class HelpButton extends Component {
  render({ onClick = () => {} }, { }) {
    return html`
<button
  class='btn btn-icon'
  type='button'
  title='Show help'
  aria-label='Show piece movement help'
  onClick=${onClick}>?</button>`;
  }
}


export class HelpModal extends Component {
  constructor(props) {
    super(props);
    this._onKeyDown = (event) => {
      if (event && event.key === 'Escape') {
        this._dismiss();
      }
    };
  }

  _dismiss() {
    const closeHandler = this.props.onClose || this.props.onClick;
    if (typeof closeHandler === 'function') {
      closeHandler();
    }
  }

  componentDidMount() {
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', this._onKeyDown);
    }
  }

  componentWillUnmount() {
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', this._onKeyDown);
    }
  }

  render({ onClose = null, onClick = null }, { }) {
    const dismiss = () => {
      const handler = onClose || onClick;
      if (typeof handler === 'function') {
        handler();
      }
    };

    return html`
<div class='modal-backdrop' onClick=${dismiss}>
  <div
    class='modal help-modal'
    role='dialog'
    aria-modal='true'
    aria-labelledby='help-modal-title'
    onClick=${(event) => event.stopPropagation()}>
    <div class='modal-header'>
      <h2 id='help-modal-title' class='modal-title'>How pieces move</h2>
      <button
        type='button'
        class='modal-close-btn'
        aria-label='Close help'
        onClick=${dismiss}>×</button>
    </div>

    <div class='help-modal-body'>
      <ul class='help-legend'>
        <li>
          <b>M</b>: Piece can move to this square.
          <ul>
            <li>Only the Knight (♘) can skip pieces.</li>
          </ul>
        </li>
        <li>
          <b>A</b>: Piece can attack or sacrifice on this square.
          <ul>
            <li id='knight-attack'>
              <b>♘</b>: Can only attack or sacrifice on <span class='knight-skip'>(MA)</span> squares when skipping a piece in between.
            </li>
            <li>
              <b>♔</b>: Cannot sacrifice or be sacrificed.
            </li>
          </ul>
        </li>
      </ul>

      <div class='help-moves-grid'>
        <div class='piece-moves'>
          <div class='piece-moves-title'>King (♔)</div>
          <table class='moves-table'>
            <tbody>
              <tr>
                <td></td><td></td><td></td><td></td><td></td>
              </tr>
              <tr>
                <td></td><td>MA</td><td>MA</td><td>MA</td><td></td>
              </tr>
              <tr>
                <td></td><td>MA</td><td>♔</td><td>MA</td><td></td>
              </tr>
              <tr>
                <td></td><td>MA</td><td>MA</td><td>MA</td><td></td>
              </tr>
              <tr>
                <td></td><td></td><td></td><td></td><td></td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class='piece-moves'>
          <div class='piece-moves-title'>Pawn (♙)</div>
          <table class='moves-table'>
            <tbody>
              <tr>
                <td></td><td></td><td></td><td></td><td></td>
              </tr>
              <tr>
                <td></td><td></td><td>M</td><td></td><td></td>
              </tr>
              <tr>
                <td></td><td>A</td><td>M</td><td>A</td><td></td>
              </tr>
              <tr>
                <td></td><td></td><td>♙</td><td></td><td></td>
              </tr>
              <tr>
                <td></td><td></td><td></td><td></td><td></td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class='piece-moves'>
          <div class='piece-moves-title'>Knight (♘)</div>
          <table class='moves-table'>
            <tbody>
              <tr>
                <td></td><td></td><td></td><td></td><td></td>
              </tr>
              <tr>
                <td class='knight-skip' title='Only legal if there is a piece to skip.'>MA</td>
                <td></td>
                <td class='knight-skip' title='Only legal if there is a piece to skip.'>MA</td>
                <td></td>
                <td class='knight-skip' title='Only legal if there is a piece to skip.'>MA</td>
              </tr>
              <tr>
                <td></td><td>M</td><td>M</td><td>M</td><td></td>
              </tr>
              <tr>
                <td class='knight-skip' title='Only legal if there is a piece to skip.'>MA</td>
                <td>M</td>
                <td>♘</td>
                <td>M</td>
                <td class='knight-skip' title='Only legal if there is a piece to skip.'>MA</td>
              </tr>
              <tr>
                <td></td><td>M</td><td>M</td><td>M</td><td></td>
              </tr>
              <tr>
                <td class='knight-skip' title='Only legal if there is a piece to skip.'>MA</td>
                <td></td>
                <td class='knight-skip' title='Only legal if there is a piece to skip.'>MA</td>
                <td></td>
                <td class='knight-skip' title='Only legal if there is a piece to skip.'>MA</td>
              </tr>
              <tr>
                <td></td><td></td><td></td><td></td><td></td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class='piece-moves'>
          <div class='piece-moves-title'>Rook (♖)</div>
          <table class='moves-table'>
            <tbody>
              <tr><td></td><td></td><td>MA</td><td></td><td></td></tr>
              <tr><td></td><td></td><td>MA</td><td></td><td></td></tr>
              <tr><td></td><td></td><td>MA</td><td></td><td></td></tr>
              <tr><td></td><td></td><td>MA</td><td></td><td></td></tr>
              <tr><td>MA</td><td>MA</td><td>♖</td><td>MA</td><td>MA</td></tr>
              <tr><td></td><td></td><td>MA</td><td></td><td></td></tr>
              <tr><td></td><td></td><td>MA</td><td></td><td></td></tr>
              <tr><td></td><td></td><td>MA</td><td></td><td></td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div class='help-modal-footer'>
        <a
          class='rules-link'
          href='rules.html'
          target='_blank'
          rel='noopener noreferrer'
        >Full rules</a>
        <button type='button' class='btn' onClick=${dismiss}>Close</button>
      </div>
    </div>
  </div>
</div>
`;
  }
}
