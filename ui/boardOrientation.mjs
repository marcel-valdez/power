// jshint esversion: 6

import { Side } from '../core/power.common.mjs';


/**
 * Returns true when the board should be rotated 180 degrees so the human
 * player's pieces sit along the bottom of the screen.
 */
export function isBoardFlipped(playerSide) {
  return playerSide === Side.BLACK;
}

/**
 * Returns rows paired with their true logical y index, reversed when flipped
 * without mutating the input array.
 */
export function getDisplayRows(rows = [], flipped = false) {
  const mapped = rows.map((row, y) => ({ row, y }));
  return flipped ? mapped.reverse() : mapped;
}

/**
 * Returns cells paired with their true logical x index, reversed when flipped
 * without mutating the input array.
 */
export function getDisplayCells(row = [], flipped = false) {
  const mapped = row.map((piece, x) => ({ piece, x }));
  return flipped ? mapped.reverse() : mapped;
}
