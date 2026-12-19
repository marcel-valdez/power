// jshint esversion: 8

import { Board } from '../../core/board.mjs';
import { Side } from '../../core/power.common.mjs';
import { addTest, assert } from '../../tests/test_framework.mjs';
import {
  getDisplayCells,
  getDisplayRows,
  isBoardFlipped
} from '../../ui/boardOrientation.mjs';
import { RowUi } from '../../ui/row.mjs';
import { CpuSide, resolveSidesForCpuSide } from '../../ui/sideSelector.mjs';


addTest('isBoardFlipped: flips only when playerSide is BLACK', () => {
  assert.equals(isBoardFlipped(Side.WHITE), false);
  assert.equals(isBoardFlipped(Side.BLACK), true);

  assert.equals(
    isBoardFlipped(resolveSidesForCpuSide(CpuSide.BLACK).playerSide),
    false
  );
  assert.equals(
    isBoardFlipped(resolveSidesForCpuSide(CpuSide.WHITE).playerSide),
    true
  );
  assert.equals(
    isBoardFlipped(resolveSidesForCpuSide(CpuSide.NONE).playerSide),
    false
  );
});

addTest('getDisplayRows: preserves order when unflipped and reverses without mutating when flipped', () => {
  const board = new Board();
  const rows = board.getRows();
  const originalFirstRow = rows[0];
  const originalLastRow = rows[7];

  const unflipped = getDisplayRows(rows, false);
  assert.deepEquals(
    unflipped.map((entry) => entry.y),
    [0, 1, 2, 3, 4, 5, 6, 7]
  );
  assert.equals(unflipped[0].row[0].side, Side.BLACK);
  assert.equals(unflipped[7].row[0].side, Side.WHITE);

  const flipped = getDisplayRows(rows, true);
  assert.deepEquals(
    flipped.map((entry) => entry.y),
    [7, 6, 5, 4, 3, 2, 1, 0]
  );
  assert.equals(flipped[0].row[0].side, Side.WHITE);
  assert.equals(flipped[7].row[0].side, Side.BLACK);
  assert.equals(flipped[0].row, originalLastRow);
  assert.equals(flipped[7].row, originalFirstRow);

  // Input array must remain untouched.
  assert.equals(rows[0], originalFirstRow);
  assert.equals(rows[7], originalLastRow);
});

addTest('getDisplayCells: preserves order when unflipped and reverses without mutating when flipped', () => {
  const row = new Board().getRows()[0];
  const originalFirstPiece = row[0];
  const originalLastPiece = row[4];

  const unflipped = getDisplayCells(row, false);
  assert.deepEquals(
    unflipped.map((entry) => entry.x),
    [0, 1, 2, 3, 4]
  );
  assert.equals(unflipped[0].piece, originalFirstPiece);
  assert.equals(unflipped[4].piece, originalLastPiece);

  const flipped = getDisplayCells(row, true);
  assert.deepEquals(
    flipped.map((entry) => entry.x),
    [4, 3, 2, 1, 0]
  );
  assert.equals(flipped[0].piece, originalLastPiece);
  assert.equals(flipped[4].piece, originalFirstPiece);

  // Input array must remain untouched.
  assert.equals(row[0], originalFirstPiece);
  assert.equals(row[4], originalLastPiece);
});

addTest('RowUi.render: keeps logical coordinates and highlights when flipped', () => {
  const row = new Board().getRows()[0];
  const rowUi = new RowUi();
  const clicked = [];

  const unflippedVNode = rowUi.render({
    y: 0,
    row,
    flipped: false,
    onClickPiece: (pos) => clicked.push(pos)
  }, {});
  const unflippedCells = unflippedVNode.props.children;
  assert.deepEquals(
    unflippedCells.map((cell) => cell.props.x),
    [0, 1, 2, 3, 4]
  );
  unflippedCells[0].props.onClick();
  assert.deepEquals(clicked, [[0, 0]]);

  clicked.length = 0;
  const flippedVNode = rowUi.render({
    y: 0,
    row,
    flipped: true,
    selectedPos: [1, 0],
    markedSrc: [3, 0],
    markedDst: [2, 0],
    invalidPos: [4, 0],
    onClickPiece: (pos) => clicked.push(pos),
    isValidMovePositionFn: (x, y) => x === 1 && y === 0,
    oddsForPieceFn: (x, y) => (x === 4 && y === 0 ? 0.75 : 0.0)
  }, {});
  const flippedCells = flippedVNode.props.children;
  assert.deepEquals(
    flippedCells.map((cell) => cell.props.x),
    [4, 3, 2, 1, 0]
  );
  assert.deepEquals(
    flippedCells.map((cell) => cell.key),
    [4, 3, 2, 1, 0]
  );

  flippedCells[0].props.onClick();
  flippedCells[4].props.onClick();
  assert.deepEquals(clicked, [[4, 0], [0, 0]]);

  // Visual indices correspond to x = [4, 3, 2, 1, 0].
  assert.equals(flippedCells[0].props.isInvalidTarget, true);
  assert.equals(flippedCells[0].props.oddsForPiece, 0.75);
  assert.equals(flippedCells[1].props.isSrcPiece, true);
  assert.equals(flippedCells[2].props.isDstPiece, true);
  assert.equals(flippedCells[3].props.isSelected, true);
  assert.equals(flippedCells[3].props.isValidMovePosition, true);
  assert.equals(flippedCells[1].props.isSelected, false);
  assert.equals(flippedCells[4].props.isInvalidTarget, false);
  assert.equals(flippedCells[4].props.oddsForPiece, 0.0);
});
