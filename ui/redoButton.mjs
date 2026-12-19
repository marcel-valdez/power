// jshint esversion: 6

import {html, Component} from '../ui/renderer.mjs';


export class RedoButton extends Component {
  render({ onClick = () => {}, disabled = false }, { }) {
    return html`<button title="Redo last action" class='btn' type='button' disabled=${disabled} onClick=${onClick}>
⤻
</button>`;
  }
}
