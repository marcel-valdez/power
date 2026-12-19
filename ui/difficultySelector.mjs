// jshint esversion: 6

import { html, Component } from '../ui/renderer.mjs';


export const DifficultyLevel = Object.freeze({
  EASY: 'EASY',
  MEDIUM: 'MEDIUM',
  HARD: 'HARD',
  XHARD: 'XHARD'
});

export const DIFFICULTY_CONFIGS = Object.freeze({
  [DifficultyLevel.EASY]: Object.freeze({
    id: DifficultyLevel.EASY,
    label: 'Easy',
    maxDepth: 1,
    timeLimitMillis: 5000
  }),
  [DifficultyLevel.MEDIUM]: Object.freeze({
    id: DifficultyLevel.MEDIUM,
    label: 'Medium',
    maxDepth: 2,
    timeLimitMillis: 15000
  }),
  [DifficultyLevel.HARD]: Object.freeze({
    id: DifficultyLevel.HARD,
    label: 'Hard',
    maxDepth: 3,
    timeLimitMillis: 30000
  }),
  [DifficultyLevel.XHARD]: Object.freeze({
    id: DifficultyLevel.XHARD,
    label: 'XHard',
    maxDepth: 10,
    timeLimitMillis: 1000
  })
});

const DIFFICULTY_OPTIONS = Object.freeze([
  DIFFICULTY_CONFIGS[DifficultyLevel.EASY],
  DIFFICULTY_CONFIGS[DifficultyLevel.MEDIUM],
  DIFFICULTY_CONFIGS[DifficultyLevel.HARD],
  DIFFICULTY_CONFIGS[DifficultyLevel.XHARD]
]);

export function getDifficultyConfig(level) {
  if (Object.prototype.hasOwnProperty.call(DIFFICULTY_CONFIGS, level)) {
    return DIFFICULTY_CONFIGS[level];
  }
  return DIFFICULTY_CONFIGS[DifficultyLevel.HARD];
}

export class DifficultySelector extends Component {
  render({
    difficulty = DifficultyLevel.HARD,
    disabled = false,
    onChange = () => {}
  }, { }) {
    const options = DIFFICULTY_OPTIONS.map(
      ({ id, label }) => html`<option value=${id}>${label}</option>`
    );

    return html`
<select
  class='btn difficulty-selector'
  aria-label='Select AI difficulty'
  title='Select AI difficulty'
  value=${difficulty}
  disabled=${disabled}
  onChange=${(event) => onChange(event.target.value)}>
  ${options}
</select>`;
  }
}
