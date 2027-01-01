import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle } from 'lucide-react';

interface HelpTipProps {
  label: string;
  text: string;
}

interface PopoverCoords {
  top: number;
  left: number;
  placement: 'above' | 'below';
}

const POPOVER_MAX_WIDTH = 248;
const VIEWPORT_MARGIN = 10;
const TRIGGER_GAP = 8;

export function HelpTip({ label, text }: HelpTipProps) {
  const tooltipId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [coords, setCoords] = useState<PopoverCoords | null>(null);

  const isOpen = !dismissed && (hovered || focused || pinned);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popoverWidth = Math.min(POPOVER_MAX_WIDTH, vw - VIEWPORT_MARGIN * 2);
    const popoverHeight = popoverRef.current?.offsetHeight ?? 76;

    const centeredLeft = rect.left + rect.width / 2 - popoverWidth / 2;
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(vw - popoverWidth - VIEWPORT_MARGIN, centeredLeft)
    );

    const canFitAbove = rect.top >= popoverHeight + TRIGGER_GAP + VIEWPORT_MARGIN;
    const canFitBelow = vh - rect.bottom >= popoverHeight + TRIGGER_GAP + VIEWPORT_MARGIN;
    const placement: 'above' | 'below' = canFitAbove || !canFitBelow ? 'above' : 'below';

    const top =
      placement === 'above'
        ? Math.max(VIEWPORT_MARGIN, rect.top - popoverHeight - TRIGGER_GAP)
        : Math.min(vh - popoverHeight - VIEWPORT_MARGIN, rect.bottom + TRIGGER_GAP);

    setCoords({ top, left, placement });
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return;
    updatePosition();
    const frame = requestAnimationFrame(updatePosition);
    return () => cancelAnimationFrame(frame);
  }, [isOpen, updatePosition]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setPinned(false);
        setHovered(false);
        setDismissed(true);
      }
    };

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !triggerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setPinned(false);
        setHovered(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen, updatePosition]);

  const handleClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDismissed(false);
    setPinned((prev) => !prev);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`help-tip-btn ${isOpen ? 'active' : ''}`}
        aria-label={`Help: ${label}`}
        aria-expanded={isOpen}
        aria-describedby={isOpen ? tooltipId : undefined}
        onClick={handleClick}
        onMouseEnter={() => {
          setDismissed(false);
          setHovered(true);
        }}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => {
          setDismissed(false);
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
          setDismissed(false);
        }}
      >
        <HelpCircle size={13} aria-hidden="true" />
      </button>
      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            id={tooltipId}
            role="tooltip"
            className={`help-tip-popover ${coords?.placement ?? 'above'}`}
            style={
              coords
                ? { top: `${coords.top}px`, left: `${coords.left}px` }
                : { top: '-9999px', left: '-9999px', visibility: 'hidden' }
            }
          >
            <div className="help-tip-title">{label}</div>
            <div className="help-tip-body">{text}</div>
          </div>,
          document.body
        )}
    </>
  );
}
