// jshint esversion: 6

import {html, Component} from '../ui/renderer.mjs';
import {PieceType, Side} from '../core/power.common.mjs';
import {getSolidPieceGlyph} from '../ui/uiHelpers.mjs';


class PromoCellUi extends Component {
  getLabelForType(pieceType) {
    switch (pieceType) {
    case PieceType.KNIGHT:
      return 'Knight';
    case PieceType.ROOK:
      return 'Rook';
    default:
      throw new Error(`Piece type ${pieceType} is not a valid promotion type.`);
    }
  }

  render({
    onClick = () => {},
    type = PieceType.ROOK,
    side = Side.WHITE
  }, {}) {
    const glyph = getSolidPieceGlyph(type);
    const label = this.getLabelForType(type);
    const glyphClass = side === Side.WHITE
      ? 'promo-glyph side-white'
      : 'promo-glyph side-black';
    return html`
<button
  type='button'
  class='promo-option'
  aria-label=${`Promote to ${label}`}
  onClick=${() => onClick()}>
  <span class=${glyphClass} aria-hidden='true'>${glyph}</span>
  <span class='promo-label'>${label}</span>
</button>`;
  }
}

export class PromotionUi extends Component {

  render({
    onClick = (type = PieceType.ROOK) => {},
    side = Side.WHITE }, { }) {
    return html`
<div class='modal-backdrop'>
  <div
    class='modal promotion-modal'
    role='dialog'
    aria-modal='true'
    aria-label='Choose promotion piece'>
    <p class='promotion-title'>Promote pawn to:</p>
    <div class='promotion-options'>
      <${PromoCellUi}
        side=${side}
        type=${PieceType.KNIGHT}
        onClick=${() => onClick(PieceType.KNIGHT)} />
      <${PromoCellUi}
        side=${side}
        type=${PieceType.ROOK}
        onClick=${() => onClick(PieceType.ROOK)} />
    </div>
  </div>
</div>`;
  }
}
