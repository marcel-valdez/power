// jshint esversion: 8

import { addTest, assert } from '../test_framework.mjs';
import { DEFAULT_ENGINE_CONFIG } from '../../ai/engineWorker.mjs';
import {
  DifficultyLevel,
  DifficultySelector,
  DIFFICULTY_CONFIGS,
  getDifficultyConfig
} from '../../ui/difficultySelector.mjs';


addTest('DifficultyLevel and DIFFICULTY_CONFIGS: define Easy, Medium, Hard, and XHard presets', () => {
  assert.deepEquals(DifficultyLevel, {
    EASY: 'EASY',
    MEDIUM: 'MEDIUM',
    HARD: 'HARD',
    XHARD: 'XHARD'
  });

  assert.deepEquals(DIFFICULTY_CONFIGS, {
    EASY: { id: 'EASY', label: 'Easy', maxDepth: 1, timeLimitMillis: 5000 },
    MEDIUM: { id: 'MEDIUM', label: 'Medium', maxDepth: 2, timeLimitMillis: 15000 },
    HARD: { id: 'HARD', label: 'Hard', maxDepth: 3, timeLimitMillis: 30000 },
    XHARD: { id: 'XHARD', label: 'XHard', maxDepth: 10, timeLimitMillis: 1000 }
  });

  assert.equals(DIFFICULTY_CONFIGS.HARD.maxDepth, DEFAULT_ENGINE_CONFIG.maxDepth);
  assert.equals(DIFFICULTY_CONFIGS.HARD.timeLimitMillis, DEFAULT_ENGINE_CONFIG.timeLimitMillis);
});

addTest('getDifficultyConfig: returns matching config and defaults safely to HARD', () => {
  assert.areSame(getDifficultyConfig(DifficultyLevel.EASY), DIFFICULTY_CONFIGS.EASY);
  assert.areSame(getDifficultyConfig(DifficultyLevel.MEDIUM), DIFFICULTY_CONFIGS.MEDIUM);
  assert.areSame(getDifficultyConfig(DifficultyLevel.HARD), DIFFICULTY_CONFIGS.HARD);
  assert.areSame(getDifficultyConfig(DifficultyLevel.XHARD), DIFFICULTY_CONFIGS.XHARD);

  assert.areSame(getDifficultyConfig('UNKNOWN'), DIFFICULTY_CONFIGS.HARD);
  assert.areSame(getDifficultyConfig(undefined), DIFFICULTY_CONFIGS.HARD);
  assert.areSame(getDifficultyConfig(null), DIFFICULTY_CONFIGS.HARD);
  assert.areSame(getDifficultyConfig(''), DIFFICULTY_CONFIGS.HARD);
  assert.areSame(getDifficultyConfig('toString'), DIFFICULTY_CONFIGS.HARD);
});

addTest('DIFFICULTY_CONFIGS: depth increases through XHARD and XHARD uses 1s time limit', () => {
  const easy = getDifficultyConfig(DifficultyLevel.EASY);
  const medium = getDifficultyConfig(DifficultyLevel.MEDIUM);
  const hard = getDifficultyConfig(DifficultyLevel.HARD);
  const xhard = getDifficultyConfig(DifficultyLevel.XHARD);

  assert.equals(easy.maxDepth > 0, true);
  assert.equals(easy.maxDepth < medium.maxDepth, true);
  assert.equals(medium.maxDepth < hard.maxDepth, true);
  assert.equals(hard.maxDepth < xhard.maxDepth, true);

  assert.equals(easy.timeLimitMillis > 0, true);
  assert.equals(easy.timeLimitMillis < medium.timeLimitMillis, true);
  assert.equals(medium.timeLimitMillis < hard.timeLimitMillis, true);
  assert.equals(xhard.timeLimitMillis, 1000);
});

addTest('DifficultySelector: renders Easy, Medium, Hard, and XHard options in order', () => {
  const selector = new DifficultySelector();
  const vnode = selector.render({ difficulty: DifficultyLevel.XHARD }, {});
  assert.equals(vnode.type, 'select');
  assert.equals(vnode.props.value, DifficultyLevel.XHARD);

  const options = vnode.props.children.map((opt) => ({
    value: opt.props.value,
    label: opt.props.children
  }));
  assert.deepEquals(options, [
    { value: 'EASY', label: 'Easy' },
    { value: 'MEDIUM', label: 'Medium' },
    { value: 'HARD', label: 'Hard' },
    { value: 'XHARD', label: 'XHard' }
  ]);
});
