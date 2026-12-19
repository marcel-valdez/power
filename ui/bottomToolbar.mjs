// jshint esversion: 6

import { ResetButton } from '../ui/resetButton.mjs';
import { UndoButton } from '../ui/undoButton.mjs';
import { RedoButton } from '../ui/redoButton.mjs';
import { ResignButton } from '../ui/resignButton.mjs';
import { HelpButton } from '../ui/helpModal.mjs';
import { html, Component } from '../ui/renderer.mjs';

export class BottomToolbar extends Component {
  render ({
    resetGame = () => {},
    undoLastMove = () => {},
    redoLastMove = () => {},
    canRedo = false,
    resignGame = () => {},
    toggleHelp = () => {}
  },
  { }) {
    return html`
<div class='btn-container'>
  <${ResetButton} onClick=${resetGame} />
  <${ResignButton} onClick=${resignGame} />
  <${UndoButton} onClick=${undoLastMove} />
  <${RedoButton} onClick=${redoLastMove} disabled=${!canRedo} />
  <${HelpButton} onClick=${toggleHelp} />
</div>`;
  }
}
