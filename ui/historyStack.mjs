// jshint esversion: 6

function cleanSnapshot(state) {
  if (state === null || typeof state !== 'object') {
    return state;
  }
  return Object.assign({}, state, { selectedPos: null });
}

/**
 * Pure, zero-DOM undo/redo history manager for UI states.
 */
export class HistoryStack {
  constructor(initialState) {
    this.stateStack = initialState === undefined ? [] : [cleanSnapshot(initialState)];
    this.redoStack = [];
  }

  get canUndo() {
    return this.stateStack.length > 1;
  }

  get canRedo() {
    return this.redoStack.length > 0;
  }

  push(state) {
    this.stateStack.push(cleanSnapshot(state));
    this.redoStack = [];
  }

  undo(currentState, shouldSkipFn = () => false) {
    if (!this.canUndo) {
      return null;
    }

    let restored = this.stateStack.pop();
    while (typeof shouldSkipFn === 'function' &&
      shouldSkipFn(restored) &&
      this.stateStack.length > 1) {
      restored = this.stateStack.pop();
    }

    if (currentState !== undefined && currentState !== null) {
      this.redoStack.push(cleanSnapshot(currentState));
    }

    return cleanSnapshot(restored);
  }

  redo(currentState) {
    if (!this.canRedo) {
      return null;
    }

    const restored = this.redoStack.pop();
    if (currentState !== undefined && currentState !== null) {
      this.stateStack.push(cleanSnapshot(currentState));
    }

    return cleanSnapshot(restored);
  }

  reset(initialState) {
    this.stateStack = initialState === undefined ? [] : [cleanSnapshot(initialState)];
    this.redoStack = [];
  }

  clearRedo() {
    this.redoStack = [];
  }
}
