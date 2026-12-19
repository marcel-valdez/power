// jshint esversion: 6

import { ResetButton } from '../ui/resetButton.mjs';
import { UndoButton } from '../ui/undoButton.mjs';
import { RedoButton } from '../ui/redoButton.mjs';
import { ResignButton } from '../ui/resignButton.mjs';
import { HelpButton } from '../ui/helpModal.mjs';
import { CpuSide, SideSelector } from '../ui/sideSelector.mjs';
import { html, Component } from '../ui/renderer.mjs';

export class BottomToolbar extends Component {
  render ({
    resetGame = () => {},
    undoLastMove = () => {},
    redoLastMove = () => {},
    canRedo = false,
    resignGame = () => {},
    toggleHelp = () => {},
    cpuSide = CpuSide.BLACK,
    onCpuSideChange = () => {}
  },
  { }) {
    return html`
<div class='btn-container'>
  <${ResetButton} onClick=${resetGame} />
  <${ResignButton} onClick=${resignGame} />
  <${UndoButton} onClick=${undoLastMove} />
  <${RedoButton} onClick=${redoLastMove} disabled=${!canRedo} />
  <${SideSelector} cpuSide=${cpuSide} onChange=${onCpuSideChange} />
  <${HelpButton} onClick=${toggleHelp} />
</div>`;
  }
}
