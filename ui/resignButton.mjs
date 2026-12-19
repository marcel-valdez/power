// jshint esversion: 6

import {html, Component} from '../ui/renderer.mjs';


export class ResignButton extends Component {
  render({ onClick = () => {}, disabled = false }, { }) {
    return html`
<button
  class='btn'
  type='button'
  title='Forfeit the game.'
  disabled=${disabled}
  onClick=${onClick}>Resign</button>`;
  }
}
