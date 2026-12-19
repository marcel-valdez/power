// jshint esversion: 6

import {html, Component} from '../ui/renderer.mjs';


export class EngineThinkingModal extends Component {
  render({ }, { }) {
    return html`<div class='thinking' role='status' aria-live='polite'>
  <img src='ui/thinking.gif' alt='' width='24' height='24' class='thinking-icon' />
  <span>Thinking…</span>
</div>`;
  }
}
