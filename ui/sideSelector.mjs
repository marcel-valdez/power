// jshint esversion: 6

import { Side } from '../core/power.common.mjs';
import { html, Component } from '../ui/renderer.mjs';


export const CpuSide = Object.freeze({
  BLACK: Side.BLACK,
  WHITE: Side.WHITE,
  NONE: 'NONE',
  ONLINE: 'ONLINE'
});

const CPU_SIDE_OPTIONS = Object.freeze([
  { value: CpuSide.BLACK, label: 'CPU: Black' },
  { value: CpuSide.WHITE, label: 'CPU: White' },
  { value: CpuSide.NONE, label: 'CPU: None (2P)' },
  { value: CpuSide.ONLINE, label: 'Online (PvP)' }
]);

export function resolveSidesForCpuSide(cpuSide) {
  if (cpuSide === CpuSide.ONLINE) {
    return {
      cpuSide: CpuSide.ONLINE,
      opponentSide: Side.BLACK,
      playerSide: Side.WHITE
    };
  }

  if (cpuSide === CpuSide.NONE) {
    return {
      cpuSide: CpuSide.NONE,
      opponentSide: null,
      playerSide: Side.WHITE
    };
  }

  if (cpuSide === CpuSide.WHITE) {
    return {
      cpuSide: CpuSide.WHITE,
      opponentSide: Side.WHITE,
      playerSide: Side.BLACK
    };
  }

  if (cpuSide === CpuSide.BLACK) {
    return {
      cpuSide: CpuSide.BLACK,
      opponentSide: Side.BLACK,
      playerSide: Side.WHITE
    };
  }

  throw new Error(`Invalid CPU side: ${cpuSide}`);
}

export class SideSelector extends Component {
  render({ cpuSide = CpuSide.BLACK, onChange = () => {} }, { }) {
    const options = CPU_SIDE_OPTIONS.map(
      ({ value, label }) => html`<option value=${value}>${label}</option>`
    );

    return html`
<select
  class='btn side-selector'
  aria-label='Select computer side'
  title='Select which side the computer plays.'
  value=${cpuSide}
  onChange=${(event) => onChange(event.target.value)}>
  ${options}
</select>`;
  }
}
