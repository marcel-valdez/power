// jshint esversion: 6

import { addTest, assert } from '../test_framework.mjs';
import { HistoryStack } from '../../ui/historyStack.mjs';

function makeState(step, extra = {}) {
  return Object.assign({
    step,
    side: 'WHITE',
    selectedPos: null,
    pendingPromotion: false,
    inProgress: true
  }, extra);
}

addTest('Empty and single-entry stack are no-ops on undo and redo', () => {
  // given
  const emptyHistory = new HistoryStack();
  const baseState = makeState(0);
  const baseHistory = new HistoryStack(baseState);

  // then
  assert.equals(false,emptyHistory.canUndo);
  assert.equals(false,emptyHistory.canRedo);
  assert.isNull(emptyHistory.undo(baseState));
  assert.isNull(emptyHistory.redo(baseState));
  assert.equals(false,emptyHistory.canRedo);

  assert.equals(false,baseHistory.canUndo);
  assert.equals(false,baseHistory.canRedo);
  assert.isNull(baseHistory.undo(baseState));
  assert.isNull(baseHistory.redo(baseState));
  assert.equals(baseHistory.stateStack.length, 1);
  assert.equals(false,baseHistory.canRedo);
});

addTest('Push adds clean snapshot and enables undo', () => {
  // given
  const base = makeState(0);
  const history = new HistoryStack(base);

  // when
  history.push(makeState(0, { selectedPos: [1, 2] }));

  // then
  assert.equals(true,history.canUndo);
  assert.equals(false,history.canRedo);
  assert.equals(history.stateStack.length, 2);
  assert.isNull(history.stateStack[1].selectedPos);
});

addTest('Undo and redo single step with clean selectedPos snapshot', () => {
  // given
  const s0 = makeState(0);
  const s1 = makeState(1, { selectedPos: [3, 4] });
  const history = new HistoryStack(s0);
  history.push(s0);

  // when
  const undone = history.undo(s1);

  // then
  assert.deepEquals(undone, makeState(0));
  assert.equals(false,history.canUndo);
  assert.equals(true,history.canRedo);
  assert.isNull(history.redoStack[0].selectedPos);

  // when
  const redone = history.redo(makeState(0, { selectedPos: [2, 2] }));

  // then
  assert.deepEquals(redone, makeState(1, { selectedPos: null }));
  assert.equals(true,history.canUndo);
  assert.equals(false,history.canRedo);
  assert.isNull(history.stateStack[1].selectedPos);
});

addTest('Multi-step undo and redo preserve LIFO order', () => {
  // given
  const s0 = makeState(0);
  const s1 = makeState(1);
  const s2 = makeState(2);
  const s3 = makeState(3);
  const history = new HistoryStack(s0);
  history.push(s0);
  history.push(s1);
  history.push(s2);

  // when: undo 3 -> 2 -> 1 -> 0
  const r1 = history.undo(s3);
  const r2 = history.undo(r1);
  const r3 = history.undo(r2);

  // then
  assert.equals(r1.step, 2);
  assert.equals(r2.step, 1);
  assert.equals(r3.step, 0);
  assert.equals(false,history.canUndo);
  assert.equals(true,history.canRedo);
  assert.isNull(history.undo(r3));

  // when: redo 0 -> 1 -> 2 -> 3
  const f1 = history.redo(r3);
  const f2 = history.redo(f1);
  const f3 = history.redo(f2);

  // then
  assert.equals(f1.step, 1);
  assert.equals(f2.step, 2);
  assert.equals(f3.step, 3);
  assert.equals(true,history.canUndo);
  assert.equals(false,history.canRedo);
  assert.isNull(history.redo(f3));
});

addTest('Undo skips opponent turn and redo restores full turn', () => {
  // given
  const s0 = makeState(0, { side: 'WHITE' });
  const s1 = makeState(1, { side: 'BLACK' });
  const s2 = makeState(2, { side: 'WHITE' });
  const shouldSkip = (state) =>
    state.inProgress && !state.pendingPromotion && state.side === 'BLACK';

  const history = new HistoryStack(s0);
  history.push(s0);
  history.push(s1);

  // when: undo from s2 skips s1 and returns s0
  const undone = history.undo(s2, shouldSkip);

  // then
  assert.equals(undone.step, 0);
  assert.equals(history.stateStack.length, 1);
  assert.equals(false,history.canUndo);
  assert.equals(true,history.canRedo);

  // when: redo restores s2, and subsequent undo returns to s0
  const redone = history.redo(undone);
  assert.equals(redone.step, 2);
  assert.equals(true,history.canUndo);
  assert.equals(false,history.canRedo);

  const undoneAgain = history.undo(redone, shouldSkip);
  assert.equals(undoneAgain.step, 0);
  assert.equals(false,history.canUndo);
});

addTest('Undo skip keeps at least the base state on stack', () => {
  // given
  const base = makeState(0, { side: 'WHITE' });
  const oppOnly = makeState(1, { side: 'BLACK' });
  const cur = makeState(2, { side: 'WHITE' });
  const history = new HistoryStack(base);
  history.push(oppOnly);

  // when
  const restored = history.undo(cur, (s) => s.side === 'BLACK');

  // then
  assert.equals(restored.step, 1);
  assert.equals(history.stateStack.length, 1);
  assert.deepEquals(history.stateStack[0], base);
});

addTest('Push, clearRedo, and reset clear redo stack', () => {
  // given
  const s0 = makeState(0);
  const s1 = makeState(1);
  const s2 = makeState(2);
  const history = new HistoryStack(s0);
  history.push(s0);
  history.push(s1);
  const afterUndo = history.undo(s2);
  assert.equals(true,history.canRedo);

  // when: push clears redo
  history.push(afterUndo);

  // then
  assert.equals(false,history.canRedo);
  assert.isNull(history.redo(s2));

  // given: redo available again
  history.undo(s2);
  assert.equals(true,history.canRedo);

  // when: clearRedo clears redo without touching undo stack
  const undoLen = history.stateStack.length;
  history.clearRedo();

  // then
  assert.equals(false,history.canRedo);
  assert.equals(history.stateStack.length, undoLen);

  // given: redo available again
  history.push(s1);
  history.undo(s2);
  assert.equals(true,history.canRedo);

  // when: reset resets undo stack to initialState and clears redo stack
  history.reset(s0);

  // then
  assert.equals(history.stateStack.length, 1);
  assert.equals(false,history.canUndo);
  assert.equals(false,history.canRedo);
});
