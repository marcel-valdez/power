// jshint esversion: 6

import {html, Component} from '../ui/renderer.mjs';


export class UndoButton extends Component {
  render({ onClick = () => {}, disabled = false }, { }) {
    return html`<button
  title='Undo last action'
  aria-label='Undo last action'
  class='btn btn-icon'
  type='button'
  disabled=${disabled}
  onClick=${onClick}>⤺</button>`;
  }
}
