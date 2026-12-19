// jshint esversion: 6

import { ResetButton } from '../ui/resetButton.mjs';
import { UndoButton } from '../ui/undoButton.mjs';
import { RedoButton } from '../ui/redoButton.mjs';
import { ResignButton } from '../ui/resignButton.mjs';
import { HelpButton } from '../ui/helpModal.mjs';
import { CpuSide, SideSelector } from '../ui/sideSelector.mjs';
import { DifficultyLevel, DifficultySelector } from '../ui/difficultySelector.mjs';
import { html, Component } from '../ui/renderer.mjs';

export class BottomToolbar extends Component {
  render ({
    resetGame = () => {},
    undoLastMove = () => {},
    redoLastMove = () => {},
    canUndo = true,
    undoDisabled = false,
    canRedo = false,
    resignGame = () => {},
    canResign = true,
    toggleHelp = () => {},
    cpuSide = CpuSide.BLACK,
    onCpuSideChange = () => {},
    difficulty = DifficultyLevel.HARD,
    onDifficultyChange = () => {}
  },
  { }) {
    return html`
<div class='btn-container'>
  <div class='toolbar-actions'>
    <${UndoButton} onClick=${undoLastMove} disabled=${undoDisabled || !canUndo} />
    <${RedoButton} onClick=${redoLastMove} disabled=${!canRedo} />
    <${ResetButton} onClick=${resetGame} />
    <${ResignButton} onClick=${resignGame} disabled=${!canResign} />
    <${HelpButton} onClick=${toggleHelp} />
  </div>
  <div class='toolbar-settings'>
    <${SideSelector} cpuSide=${cpuSide} onChange=${onCpuSideChange} />
    <${DifficultySelector}
      difficulty=${difficulty}
      disabled=${cpuSide === CpuSide.NONE || cpuSide === CpuSide.ONLINE}
      onChange=${onDifficultyChange} />
  </div>
</div>`;
  }
}
