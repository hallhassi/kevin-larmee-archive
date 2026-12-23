import {
  ArrowLeftRight,
  Clipboard,
  ClipboardMinus,
  ClipboardPlus,
  Keyboard,
  Minus,
  Redo,
  Scan,
  Tags,
  Undo,
} from 'lucide-react';
import type { ViewLevel } from '../types/archive';

interface MobileHudProps {
  viewLevel: ViewLevel;
  canEdit: boolean;
  keyboardOpen: boolean;
  hasPrevMiddleView: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canSelectAll: boolean;
  canCopy: boolean;
  canCut: boolean;
  canPaste: boolean;
  canDelete: boolean;
  ctrlArmed: boolean;
  shiftArmed: boolean;
  taggingOpen: boolean;
  onToggleKeyboard: () => void;
  onToggleLastView: () => void;
  onToggleTagMode: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSelectAll: () => void;
  onCopy: () => void;
  onCut: () => void;
  onPaste: () => void;
  onDelete: () => void;
  onToggleCtrl: () => void;
  onToggleShift: () => void;
}

const SQ_BTN =
  'w-11 h-11 aspect-square flex items-center justify-center bg-[var(--bg)]/92 border border-[var(--fg)] text-[var(--fg)] active:bg-[var(--fg)] active:text-[var(--bg)] cursor-pointer select-none outline-none focus:outline-none focus-visible:outline-none';

/**
 * Flush, zero-gap Mobile Keyboard HUD (all action keys activated by the bottom-left Keyboard button):
 * - Top/Middle Views: View (top-left), Tag/Undo/Redo (top-right below Download),
 *   Minus above Keyboard, [Paste][Copy][Cut], and [Keyboard][Select All][ctrl][shift].
 * - Bottom View: Keyboard in bottom-left corner; when active, shows Tag/Undo/Redo below Download
 *   and Minus/Copy above Keyboard while leaving bottom-right clear for the next-image arrow.
 */
export function MobileHud({
  viewLevel,
  canEdit,
  keyboardOpen,
  hasPrevMiddleView,
  canUndo,
  canRedo,
  canSelectAll,
  canCopy,
  canCut,
  canPaste,
  canDelete,
  ctrlArmed,
  shiftArmed,
  taggingOpen,
  onToggleKeyboard,
  onToggleLastView,
  onToggleTagMode,
  onUndo,
  onRedo,
  onSelectAll,
  onCopy,
  onCut,
  onPaste,
  onDelete,
  onToggleCtrl,
  onToggleShift,
}: MobileHudProps) {
  const isBottom = viewLevel === 'bottom';

  const showViewKey = keyboardOpen && viewLevel === 'middle' && hasPrevMiddleView;
  const showTagKey = keyboardOpen && canEdit && (viewLevel === 'middle' || isBottom);
  const showUndoKey = keyboardOpen && canUndo;
  const showRedoKey = keyboardOpen && canRedo;
  const hasTopRightStack = showTagKey || showUndoKey || showRedoKey;
  const hasClipboardRow = !isBottom && (canPaste || canCopy || canCut);

  return (
    <>
      {/* Top-left below Home button (Middle View): View toggle key styled like other mobile keys */}
      {showViewKey && (
        <div className="fixed top-11 left-0 z-40 md:hidden">
          <div
            role="button"
            tabIndex={0}
            aria-label="Toggle previous view"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onToggleLastView}
            className={`${SQ_BTN} border-l-0`}
          >
            <ArrowLeftRight size={18} />
          </div>
        </div>
      )}

      {/* Top-right directly below Download: Tag -> Undo -> Redo (styled like mobile keys, flush with right edge & each other) */}
      {hasTopRightStack && (
        <div className="fixed top-11 right-0 z-30 md:hidden flex flex-col items-end gap-0">
          {showTagKey && (
            <div
              role="button"
              tabIndex={0}
              aria-label="Tag mode"
              onClick={onToggleTagMode}
              className={`${SQ_BTN} border-r-0 ${showUndoKey || showRedoKey ? '-mb-px' : ''} ${
                taggingOpen ? 'bg-[var(--fg)]! text-[var(--bg)]!' : ''
              }`}
            >
              <Tags size={18} />
            </div>
          )}
          {showUndoKey && (
            <div
              role="button"
              tabIndex={0}
              aria-label="Undo"
              onClick={onUndo}
              className={`${SQ_BTN} border-r-0 ${showRedoKey ? '-mb-px' : ''}`}
            >
              <Undo size={18} />
            </div>
          )}
          {showRedoKey && (
            <div
              role="button"
              tabIndex={0}
              aria-label="Redo"
              onClick={onRedo}
              className={`${SQ_BTN} border-r-0`}
            >
              <Redo size={18} />
            </div>
          )}
        </div>
      )}

      {/* Bottom flush mobile HUD */}
      <div className="fixed inset-x-0 bottom-0 z-30 md:hidden pointer-events-none flex flex-col gap-0">
        {keyboardOpen && (
          <div className="flex items-end justify-between gap-0">
            {/* Left vertical column above Keyboard toggle: Copy (Bottom View) + Minus (delete/remove) */}
            <div className="flex flex-col items-start gap-0">
              {isBottom && canCopy && (
                <div
                  role="button"
                  tabIndex={0}
                  aria-label="Copy"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={onCopy}
                  className={`pointer-events-auto ${SQ_BTN} border-l-0 -mb-px`}
                >
                  <Clipboard size={18} />
                </div>
              )}
              {canDelete && (
                <div
                  role="button"
                  tabIndex={0}
                  aria-label="Delete or remove"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={onDelete}
                  className={`pointer-events-auto ${SQ_BTN} border-l-0 -mb-px`}
                >
                  <Minus size={18} />
                </div>
              )}
            </div>

            {/* Right clipboard block (Top/Middle Views): [Paste][Copy][Cut] */}
            <div className="flex flex-col items-end gap-0">
              {hasClipboardRow && (
                <div className="flex items-center gap-0">
                  {canPaste && (
                    <div
                      role="button"
                      tabIndex={0}
                      aria-label="Paste"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={onPaste}
                      className={`pointer-events-auto ${SQ_BTN} ${
                        canCopy || canCut ? '-mr-px' : 'border-r-0'
                      } -mb-px`}
                    >
                      <ClipboardPlus size={18} />
                    </div>
                  )}
                  {canCopy && (
                    <div
                      role="button"
                      tabIndex={0}
                      aria-label="Copy"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={onCopy}
                      className={`pointer-events-auto ${SQ_BTN} ${
                        canCut ? '-mr-px' : 'border-r-0'
                      } -mb-px`}
                    >
                      <Clipboard size={18} />
                    </div>
                  )}
                  {canCut && (
                    <div
                      role="button"
                      tabIndex={0}
                      aria-label="Cut"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={onCut}
                      className={`pointer-events-auto ${SQ_BTN} border-r-0 -mb-px`}
                    >
                      <ClipboardMinus size={18} />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Bottom row: Keyboard toggle (+ Select All to left of ctrl + ctrl + shift in Top/Middle views when open) */}
        <div className="flex items-center gap-0 w-full">
          <div
            role="button"
            tabIndex={0}
            aria-label="Toggle mobile keyboard"
            aria-pressed={keyboardOpen}
            onMouseDown={(e) => e.preventDefault()}
            onClick={onToggleKeyboard}
            className={`pointer-events-auto shrink-0 w-11 h-11 aspect-square flex items-center justify-center cursor-pointer select-none outline-none focus:outline-none focus-visible:outline-none ${
              keyboardOpen
                ? 'bg-[var(--fg)] text-[var(--bg)] border border-[var(--fg)] border-l-0 border-b-0 -mr-px'
                : 'bg-transparent text-[var(--fg)]'
            }`}
          >
            <Keyboard size={18} />
          </div>

          {keyboardOpen && !isBottom && (
            <div className="flex-1 flex items-center gap-0">
              {canSelectAll && (
                <div
                  role="button"
                  tabIndex={0}
                  aria-label="Select all"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={onSelectAll}
                  className={`pointer-events-auto shrink-0 ${SQ_BTN} border-b-0 -mr-px`}
                >
                  <Scan size={18} />
                </div>
              )}
              <div
                role="button"
                tabIndex={0}
                aria-label="Toggle Ctrl selection mode"
                onMouseDown={(e) => e.preventDefault()}
                onClick={onToggleCtrl}
                className={`pointer-events-auto flex-[2] h-11 flex items-center justify-center border border-[var(--fg)] border-b-0 -mr-px text-xs font-mono cursor-pointer select-none outline-none focus:outline-none focus-visible:outline-none ${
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
                onMouseDown={(e) => e.preventDefault()}
                onClick={onToggleShift}
                className={`pointer-events-auto flex-[3] h-11 flex items-center justify-center border border-[var(--fg)] border-b-0 border-r-0 text-xs font-mono cursor-pointer select-none outline-none focus:outline-none focus-visible:outline-none ${
                  shiftArmed
                    ? 'bg-[var(--fg)] text-[var(--bg)]'
                    : 'bg-[var(--bg)]/92 text-[var(--fg)]'
                }`}
              >
                shift
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
