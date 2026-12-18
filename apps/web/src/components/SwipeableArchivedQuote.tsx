import { useEffect, useRef, useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";

const ACTION_WIDTH = 88;
const OPEN_THRESHOLD = 44;
const AXIS_LOCK_PX = 8;

interface SwipeableArchivedQuoteProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  onRequestDelete: () => void;
  children: ReactNode;
}

export function SwipeableArchivedQuote({
  isOpen,
  onOpenChange,
  onRequestDelete,
  children,
}: SwipeableArchivedQuoteProps) {
  const [offsetX, setOffsetX] = useState(isOpen ? -ACTION_WIDTH : 0);
  const [dragging, setDragging] = useState(false);

  const startXRef = useRef(0);
  const startYRef = useRef(0);
  const baseOffsetRef = useRef(0);
  const pointerIdRef = useRef<number | null>(null);
  const axisRef = useRef<"none" | "x" | "y">("none");
  const movedRef = useRef(false);

  useEffect(() => {
    if (!dragging) {
      setOffsetX(isOpen ? -ACTION_WIDTH : 0);
    }
  }, [isOpen, dragging]);

  function finishDrag(nextOffset: number) {
    setDragging(false);
    pointerIdRef.current = null;
    axisRef.current = "none";
    const shouldOpen = nextOffset <= -OPEN_THRESHOLD;
    setOffsetX(shouldOpen ? -ACTION_WIDTH : 0);
    if (shouldOpen !== isOpen) {
      onOpenChange(shouldOpen);
    }
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    startXRef.current = e.clientX;
    startYRef.current = e.clientY;
    baseOffsetRef.current = isOpen ? -ACTION_WIDTH : 0;
    pointerIdRef.current = e.pointerId;
    axisRef.current = "none";
    movedRef.current = false;
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (pointerIdRef.current !== e.pointerId) return;
    const dx = e.clientX - startXRef.current;
    const dy = e.clientY - startYRef.current;

    if (axisRef.current === "none") {
      if (Math.abs(dx) < AXIS_LOCK_PX && Math.abs(dy) < AXIS_LOCK_PX) {
        return;
      }
      if (Math.abs(dy) > Math.abs(dx)) {
        axisRef.current = "y";
        pointerIdRef.current = null;
        return;
      }
      axisRef.current = "x";
      movedRef.current = true;
      setDragging(true);
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture is unsupported
      }
    }

    if (axisRef.current !== "x") return;

    const raw = baseOffsetRef.current + dx;
    let clamped = raw;
    if (raw > 0) {
      clamped = raw * 0.2;
    } else if (raw < -ACTION_WIDTH) {
      clamped = -ACTION_WIDTH + (raw + ACTION_WIDTH) * 0.25;
    }
    setOffsetX(clamped);
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (pointerIdRef.current !== e.pointerId) return;
    if (axisRef.current === "x") {
      finishDrag(offsetX);
    } else {
      pointerIdRef.current = null;
      axisRef.current = "none";
    }
  }

  function handlePointerCancel(e: React.PointerEvent<HTMLDivElement>) {
    if (pointerIdRef.current !== e.pointerId) return;
    finishDrag(baseOffsetRef.current);
  }

  function handleClickCapture(e: React.MouseEvent<HTMLDivElement>) {
    if (movedRef.current) {
      e.preventDefault();
      e.stopPropagation();
      movedRef.current = false;
      return;
    }
    if (isOpen) {
      e.preventDefault();
      e.stopPropagation();
      onOpenChange(false);
    }
  }

  const revealProgress = Math.min(1, Math.max(0, -offsetX / ACTION_WIDTH));

  return (
    <div className="relative overflow-hidden rounded-card bg-vela-danger">
      {/* Revealed WhatsApp-style delete action */}
      <button
        type="button"
        onClick={() => {
          onOpenChange(false);
          onRequestDelete();
        }}
        aria-label="Delete archived quote"
        tabIndex={isOpen ? 0 : -1}
        style={{
          width: `${ACTION_WIDTH}px`,
          opacity: revealProgress > 0.05 ? 1 : 0,
        }}
        className="absolute inset-y-0 right-0 flex flex-col items-center justify-center gap-1 bg-vela-danger text-white active:opacity-85 transition-opacity"
      >
        <Trash2 className="h-5 w-5" strokeWidth={2.2} />
        <span className="text-[11px] font-semibold tracking-wide">Delete</span>
      </button>

      {/* Sliding quote card foreground */}
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onClickCapture={handleClickCapture}
        style={{
          transform: `translate3d(${offsetX}px, 0, 0)`,
          transition: dragging ? "none" : "transform 240ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
        className="relative z-10 touch-pan-y select-none"
      >
        {children}
      </div>
    </div>
  );
}
