// jshint esversion: 6

import {html, Component} from '../ui/renderer.mjs';
import {PieceType, Side} from '../core/power.common.mjs';
import {getBattleCellClass} from '../ui/battleAnimation.mjs';
import {
  formatPowerBadge,
  formatWinOddsPercent,
  getOddsTone,
  getSolidPieceGlyph
} from '../ui/uiHelpers.mjs';


// TODO: In the future we probably want a different Cell type for each piece,
// right now, state is good enough.
export class CellUi extends Component {

  getHtmlClassForSide(side = Side.WHITE) {
    if (side === Side.WHITE) {
      return 'white-piece';
    } else {
      return 'black-piece';
    }
  }

  getHtmlClassForPosition(x = 0, y = 0) {
    if (x % 2 == 0) {
      if (y % 2 == 0) {
        return 'white-square';
      } else {
        return 'black-square';
      }
    } else {
      if (y % 2 == 0) {
        return 'black-square';
      } else {
        return 'white-square';
      }
    }
  }

  getHtmlClassForPieceType(pieceType = PieceType.KNIGHT) {
    switch(pieceType) {
    case PieceType.KNIGHT:
      return 'knight';
    case PieceType.PAWN:
      return 'pawn';
    case PieceType.ROOK:
      return 'rook';
    case PieceType.KING:
      return 'king';
    default:
      throw `Piece type ${pieceType} unknown.`;
    }
  }

  getHtmlClassForPiece(piece = null) {
    if (piece === null) {
      return 'empty';
    } else {
      return this.getHtmlClassForSide(piece.side) + ' ' +
        this.getHtmlClassForPieceType(piece.type);
    }
  }

  getHtmlClassForTurn(isTurnSrc = false, isTurnDst = false) {
    if (isTurnSrc) {
      return 'src-piece';
    } else if(isTurnDst) {
      return 'dst-piece';
    } else {
      return '';
    }
  }

  getHtmlContentForPiece(piece = null) {
    if (piece === null) {
      return '';
    }

    const content = getSolidPieceGlyph(piece.type);
    const badge = formatPowerBadge(piece.power);

    if (badge !== null) {
      const classes = `piece-power ${badge.variant}`;
      return html`${content}
<div class='piece-power-container'>
  <div class=${classes}>${badge.text}</div>
</div>`;
    } else {
      return html`${content}`;
    }
  }

  getHtmlClassForMoveValidity(isValidMovePosition = false) {
    if (isValidMovePosition) {
      return 'valid-move';
    } else {
      return '';
    }
  }

  getHtmlClassForSelection(isSelected = false) {
    if (isSelected) {
      return 'selected-piece';
    } else {
      return '';
    }
  }

  getHtmlClassForInvalidTarget(isInvalidTarget = false) {
    if (isInvalidTarget) {
      return 'invalid-move';
    } else {
      return '';
    }
  }

  getOddsBadgeHtmlContent(oddsForPiece = 0.0) {
    const formatted = formatWinOddsPercent(oddsForPiece);
    if (formatted === null) {
      return '';
    }
    const tone = getOddsTone(oddsForPiece);
    return html`<div class=${`battle-odds-badge odds-${tone}`}>${formatted}</div>`;
  }

  getTooltipHtmlContent(
    oddsForPiece = 0.0,
    { isTopRow = false, isLeftEdge = false, isRightEdge = false } = {}
  ) {
    const formatted = formatWinOddsPercent(oddsForPiece);
    if (formatted === null) {
      return '';
    }

    const containerClasses = ['battletooltip-container'];
    if (isTopRow) {
      containerClasses.push('tooltip-below');
    }
    if (isLeftEdge) {
      containerClasses.push('tooltip-left');
    } else if (isRightEdge) {
      containerClasses.push('tooltip-right');
    }

    return html`
<div class=${containerClasses.join(' ')}>
  <div class='battletooltip'>${formatted} win odds</div>
</div>`;
  }

  render(
    {
      piece = null,
      x = 0,
      y = 0,
      onClick = (pos = []) => {},
      isSrcPiece = false,
      isDstPiece = false,
      isSelected = false,
      isInvalidTarget = false,
      isTopRow = false,
      isLeftEdge = false,
      isRightEdge = false,
      battleAnimation = null,
      isValidMovePosition = false,
      oddsForPiece = 0.0
    },
    { })
  {
    const stdHtmlContent = this.getHtmlContentForPiece(piece);
    const battleClass = getBattleCellClass(battleAnimation, x, y);
    const oddsBadgeHtmlContent = this.getOddsBadgeHtmlContent(oddsForPiece);
    const tooltipHtmlContent = this.getTooltipHtmlContent(
      oddsForPiece,
      { isTopRow, isLeftEdge, isRightEdge }
    );
    const htmlClass = 'square' +
        ' ' + this.getHtmlClassForTurn(isSrcPiece, isDstPiece) +
        ' ' + this.getHtmlClassForSelection(isSelected) +
        ' ' + this.getHtmlClassForPosition(x, y) +
        ' ' + this.getHtmlClassForPiece(piece) +
        ' ' + this.getHtmlClassForMoveValidity(isValidMovePosition) +
        ' ' + this.getHtmlClassForInvalidTarget(isInvalidTarget);

    const pieceContentClass = battleClass
      ? 'piece-content ' + battleClass
      : 'piece-content';
    const htmlContent = piece === null
      ? ''
      : html`<div class=${pieceContentClass}>${stdHtmlContent}</div>`;
    return html`<td
      class=${htmlClass}
      onClick=${() => onClick()}>
        ${htmlContent}
        ${oddsBadgeHtmlContent}
        ${tooltipHtmlContent}
    </td>`;
  }
}
