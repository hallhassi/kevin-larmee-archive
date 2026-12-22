import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Clipboard,
  ClipboardMinus,
  ClipboardPlus,
  LogIn,
  Minus,
  Redo,
  Scan,
  Tags,
  Trash,
  Undo,
  X,
} from 'lucide-react';
import { FolderPlusCornerIcon } from './Icons';
import type { CategoryRef, ViewLevel } from '../types/archive';

interface MobileHudProps {
  viewLevel: ViewLevel;
  activeCategory: CategoryRef;
  isLockedOriginal: boolean;
  canEscape: boolean;
  canUndo: boolean;
  canRedo: boolean;
  hasPrevMiddleView: boolean;
  canEnter: boolean;
  canSelectAll: boolean;
  canCreateNew: boolean;
  canCopy: boolean;
  canCut: boolean;
  canPaste: boolean;
  canDelete: boolean;
  canCtrlDelete: boolean;
  ctrlArmed: boolean;
  shiftArmed: boolean;
  taggingOpen: boolean;
  onEscape: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onToggleLastView: () => void;
  onToggleTagMode: () => void;
  onEnter: () => void;
  onSelectAll: () => void;
  onCreateNew: () => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  onDelete: () => void;
  onCtrlDelete: () => void;
  onToggleCtrl: () => void;
  onToggleShift: () => void;
  onBottomPrev: () => void;
  onBottomNext: () => void;
}

const SQ_BTN =
  'w-11 h-11 aspect-square flex items-center justify-center bg-[var(--bg)]/92 border border-[var(--fg)] text-[var(--fg)] active:bg-[var(--fg)] active:text-[var(--bg)] cursor-pointer select-none';

/**
 * Context-aware 7-row Mobile Lucide HUD:
 * - Upper-left: square X (Esc) when applicable
 * - All buttons are 1:1 squares EXCEPT Row 7 Ctrl (2fr) and Shift (3fr) in Middle View
 * - Bottom-left: Trash (Ctrl+Del), Minus just above Trash, n (folder-plus-corner) above Minus, Scan above n
 * - Right 7-row vertical stack (top-to-bottom):
 *     Row 1: Undo
 *     Row 2: Redo
 *     Row 3: v (ArrowLeftRight, Middle only)
 *     Row 4: t (Tags, Middle & Bottom)
 *     Row 5: Enter (LogIn)
 *     Row 6: [Paste (left once available)] [Copy] [Cut]
 *     Row 7: Middle -> Ctrl (2fr) + Shift (3fr) to right of Trash; Bottom -> square [ArrowLeft][ArrowRight]
 */
export function MobileHud(props: MobileHudProps) {
  const {
    viewLevel,
    canEscape,
    canUndo,
    canRedo,
    hasPrevMiddleView,
    canEnter,
    canSelectAll,
    canCreateNew,
    canCopy,
    canCut,
    canPaste,
    canDelete,
    canCtrlDelete,
    ctrlArmed,
    shiftArmed,
    taggingOpen,
    onEscape,
    onUndo,
    onRedo,
    onToggleLastView,
    onToggleTagMode,
    onEnter,
    onSelectAll,
    onCreateNew,
    onCopy,
    onCut,
    onPaste,
    onDelete,
    onCtrlDelete,
    onToggleCtrl,
    onToggleShift,
    onBottomPrev,
    onBottomNext,
  } = props;

  const showV = viewLevel === 'middle' && hasPrevMiddleView;
  const showT = viewLevel === 'middle' || viewLevel === 'bottom';

  return (
    <>
      {/* Upper-left Escape button (only when applicable) */}
      {canEscape && (
        <div className="fixed top-12 left-2 z-30 md:hidden">
          <div
            role="button"
            tabIndex={0}
            aria-label="Escape"
            onClick={onEscape}
            className={SQ_BTN}
          >
            <X size={18} />
          </div>
        </div>
      )}

      {/* 7-row bottom touch HUD (mobile / narrow viewports) */}
      <div className="fixed inset-x-2 bottom-2 z-30 md:hidden pointer-events-none flex flex-col gap-1.5">
        {/* Row 1: Undo (right) */}
        <div className="flex justify-end min-h-0">
          {canUndo && (
            <div
              role="button"
              tabIndex={0}
              aria-label="Undo"
              onClick={onUndo}
              className={`pointer-events-auto ${SQ_BTN}`}
            >
              <Undo size={18} />
            </div>
          )}
        </div>

        {/* Row 2: Redo (right) */}
        <div className="flex justify-end min-h-0">
          {canRedo && (
            <div
              role="button"
              tabIndex={0}
              aria-label="Redo"
              onClick={onRedo}
              className={`pointer-events-auto ${SQ_BTN}`}
            >
              <Redo size={18} />
            </div>
          )}
        </div>

        {/* Row 3: v toggle previous middle view (right) */}
        <div className="flex justify-end min-h-0">
          {showV && (
            <div
              role="button"
              tabIndex={0}
              aria-label="Toggle previous view"
              onClick={onToggleLastView}
              className={`pointer-events-auto ${SQ_BTN}`}
            >
              <ArrowLeftRight size={18} />
            </div>
          )}
        </div>

        {/* Row 4: Scan (left, Select All) | Tags (right) */}
        <div className="flex items-center justify-between min-h-0">
          <div>
            {canSelectAll && (
              <div
                role="button"
                tabIndex={0}
                aria-label="Select all"
                onClick={onSelectAll}
                className={`pointer-events-auto ${SQ_BTN}`}
              >
                <Scan size={18} />
              </div>
            )}
          </div>
          <div>
            {showT && (
              <div
                role="button"
                tabIndex={0}
                aria-label="Tag mode"
                onClick={onToggleTagMode}
                className={`pointer-events-auto ${SQ_BTN} ${
                  taggingOpen ? 'bg-[var(--fg)]! text-[var(--bg)]!' : ''
                }`}
              >
                <Tags size={18} />
              </div>
            )}
          </div>
        </div>

        {/* Row 5: n (left, folder-plus-corner, just above Minus) | Enter (right, log-in) */}
        <div className="flex items-center justify-between min-h-0">
          <div>
            {canCreateNew && (
              <div
                role="button"
                tabIndex={0}
                aria-label="New collection or tag"
                onClick={onCreateNew}
                className={`pointer-events-auto ${SQ_BTN}`}
              >
                <FolderPlusCornerIcon size={18} />
              </div>
            )}
          </div>
          <div>
            {canEnter && (
              <div
                role="button"
                tabIndex={0}
                aria-label="Enter"
                onClick={onEnter}
                className={`pointer-events-auto ${SQ_BTN}`}
              >
                <LogIn size={18} />
              </div>
            )}
          </div>
        </div>

        {/* Row 6: Minus (left, just above Trash) | Clipboard group (right: Paste left of Copy, Cut) */}
        <div className="flex items-center justify-between min-h-0">
          <div>
            {canDelete && (
              <div
                role="button"
                tabIndex={0}
                aria-label="Delete or remove"
                onClick={onDelete}
                className={`pointer-events-auto ${SQ_BTN}`}
              >
                <Minus size={18} />
              </div>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {canPaste && (
              <div
                role="button"
                tabIndex={0}
                aria-label="Paste"
                onClick={onPaste}
                className={`pointer-events-auto ${SQ_BTN}`}
              >
                <ClipboardPlus size={18} />
              </div>
            )}
            {canCopy && (
              <div
                role="button"
                tabIndex={0}
                aria-label="Copy"
                onClick={onCopy}
                className={`pointer-events-auto ${SQ_BTN}`}
              >
                <Clipboard size={18} />
              </div>
            )}
            {canCut && (
              <div
                role="button"
                tabIndex={0}
                aria-label="Cut"
                onClick={onCut}
                className={`pointer-events-auto ${SQ_BTN}`}
              >
                <ClipboardMinus size={18} />
              </div>
            )}
          </div>
        </div>

        {/* Row 7 (Bottom Row): Bottom-left Trash + remainder 2:3 Ctrl/Shift (Middle) OR square ArrowLeft/ArrowRight (Bottom) */}
        <div className="flex items-center gap-1.5 min-h-[44px]">
          {canCtrlDelete ? (
            <div
              role="button"
              tabIndex={0}
              aria-label="Move to trash"
              onClick={onCtrlDelete}
              className={`pointer-events-auto shrink-0 ${SQ_BTN}`}
            >
              <Trash size={18} />
            </div>
          ) : (
            <div className="w-11 shrink-0" />
          )}

          {viewLevel === 'middle' && (
            <div className="flex-1 flex items-center gap-1.5">
              <div
                role="button"
                tabIndex={0}
                aria-label="Toggle Ctrl selection mode"
                onClick={onToggleCtrl}
                className={`pointer-events-auto flex-[2] h-11 flex items-center justify-center border border-[var(--fg)] text-xs font-mono cursor-pointer select-none ${
                  ctrlArmed
                    ? 'bg-[var(--fg)] text-[var(--bg)]'
                    : 'bg-[var(--bg)]/92 text-[var(--fg)]'
                }`}
              >
                ctrl
              </div>
              <div
                role="button"
                tabIndex={0}
                aria-label="Toggle Shift selection mode"
                onClick={onToggleShift}
                className={`pointer-events-auto flex-[3] h-11 flex items-center justify-center border border-[var(--fg)] text-xs font-mono cursor-pointer select-none ${
                  shiftArmed
                    ? 'bg-[var(--fg)] text-[var(--bg)]'
                    : 'bg-[var(--bg)]/92 text-[var(--fg)]'
                }`}
              >
                shift
              </div>
            </div>
          )}

          {viewLevel === 'bottom' && (
            <div className="flex-1 flex items-center justify-end gap-1.5">
              <div
                role="button"
                tabIndex={0}
                aria-label="Previous image"
                onClick={onBottomPrev}
                className={`pointer-events-auto ${SQ_BTN}`}
              >
                <ArrowLeft size={18} />
              </div>
              <div
                role="button"
                tabIndex={0}
                aria-label="Next image"
                onClick={onBottomNext}
                className={`pointer-events-auto ${SQ_BTN}`}
              >
                <ArrowRight size={18} />
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
