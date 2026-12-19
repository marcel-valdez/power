// jshint esversion: 6

import {html, Component} from '../ui/renderer.mjs';
import {CellUi} from '../ui/cell.mjs';
import {getDisplayCells} from '../ui/boardOrientation.mjs';


export class RowUi extends Component {
  render(
    {
      y = 0,
      row = [],
      flipped = false,
      isTopRow = false,
      selectedPos = [],
      markedSrc = [],
      markedDst = [],
      invalidPos = [],
      battleAnimation = null,
      onClickPiece = (pos = []) => {},
      isValidMovePositionFn = (x, y) => false,
      oddsForPieceFn = (x, y) => 0.0
    },
    { }) {

    const [selX = -1, selY = -1] = selectedPos || [];
    const [srcX = -1, srcY = -1] = markedSrc || [];
    const [dstX = -1, dstY = -1] = markedDst || [];
    const [invX = -1, invY = -1] = invalidPos || [];
    const displayCells = getDisplayCells(row, flipped);
    const lastCellIndex = displayCells.length - 1;
    const pieces = displayCells.map(({ piece = null, x = 0 }, index) => html`<${CellUi}
    key=${x}
    x=${x}
    y=${y}
    piece=${piece}
    isSelected=${x === selX && y === selY}
    isSrcPiece=${x === srcX && y === srcY}
    isDstPiece=${x === dstX && y === dstY}
    isInvalidTarget=${x === invX && y === invY}
    isTopRow=${isTopRow}
    isLeftEdge=${index === 0}
    isRightEdge=${index === lastCellIndex}
    battleAnimation=${battleAnimation}
    onClick=${() => onClickPiece([x, y])}
    isValidMovePosition=${isValidMovePositionFn(x, y)}
    oddsForPiece=${oddsForPieceFn(x, y)}
      />`);

    return html`<tr class='power-row'>${pieces}</tr>`;
  }
}
