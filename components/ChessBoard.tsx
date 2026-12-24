"use client";

import { useEffect, useRef, useCallback } from "react";
import { Chessground } from "chessground";
import type { Api } from "chessground/api";
import type { Config } from "chessground/config";
import type { Key, Color } from "chessground/types";
import { Chess } from "chess.js";
import "chessground/assets/chessground.base.css";
import "chessground/assets/chessground.brown.css";

interface ChessBoardProps {
  fen: string;
  onMove?: (from: string, to: string) => boolean;
  lastMove?: [string, string];
  highlightSquares?: Record<string, { background?: string; borderRadius?: string }>;
  draggable?: boolean;
  boardWidth?: number;
  orientation?: "white" | "black";
  disableAnimation?: boolean;
  showCoordinates?: boolean;
  animateMove?: boolean;  // Whether to animate piece movement
  mode?: "training" | "identification";  // training: moves stay moved; identification: snaps back (CCT)
  customArrows?: { from: string; to: string; brush?: string }[];  // Programmatic arrows (e.g. threat visualization)
  onSquareMarked?: (square: string) => void;  // Right-click on a square, or the end of a right-click drag
}

function getMovable(fen: string, draggable: boolean) {
  if (!draggable) return { color: undefined as Color | undefined, dests: new Map(), turnColor: "white" as Color };
  
  const chess = new Chess(fen);
  const dests = new Map<Key, Key[]>();
  const moves = chess.moves({ verbose: true });
  
  for (const move of moves) {
    const from = move.from as Key;
    if (!dests.has(from)) dests.set(from, []);
    dests.get(from)!.push(move.to as Key);
  }

  const turn = chess.turn() === "w" ? "white" : "black";
  return { color: turn as Color, dests, turnColor: turn as Color };
}

export default function ChessBoard({
  fen,
  onMove,
  lastMove,
  draggable = true,
  boardWidth = 480,
  orientation = "white",
  disableAnimation = false,
  showCoordinates = true,
  animateMove = true,
  mode = "training",  // "training": moves stay moved; "identification": snaps back (CCT)
  customArrows,
  onSquareMarked,
}: ChessBoardProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cgRef = useRef<Api | null>(null);
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;
  const onSquareMarkedRef = useRef(onSquareMarked);
  onSquareMarkedRef.current = onSquareMarked;
  const fenRef = useRef(fen);
  fenRef.current = fen;
  const draggableRef = useRef(draggable);
  draggableRef.current = draggable;
  const orientationRef = useRef(orientation);
  orientationRef.current = orientation;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  // Convert file/rank to square key from mouse position
  const getSquareFromEvent = useCallback((e: MouseEvent): Key | null => {
    const el = containerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const fileIndex = Math.floor((x / rect.width) * 8);
    const rankIndex = Math.floor((y / rect.height) * 8);
    if (fileIndex < 0 || fileIndex > 7 || rankIndex < 0 || rankIndex > 7) return null;
    const file = String.fromCharCode(97 + (orientationRef.current === "white" ? fileIndex : 7 - fileIndex));
    const rank = String(orientationRef.current === "white" ? 8 - rankIndex : rankIndex + 1);
    return (file + rank) as Key;
  }, []);

  const clearAnnotations = useCallback(() => cgRef.current?.setShapes([]), []);

  // Initialize Chessground
  useEffect(() => {
    if (!containerRef.current) return;

    // Destroy any previous instance
    if (cgRef.current) {
      cgRef.current.destroy();
      cgRef.current = null;
    }

    const movable = getMovable(fenRef.current, draggableRef.current);

    const config: Config = {
      fen: fenRef.current,
      orientation: orientationRef.current,
      turnColor: movable.turnColor,
      coordinates: showCoordinates,
      movable: {
        free: false,
        color: movable.color,
        dests: movable.dests,
        events: {
          after: (orig: Key, dest: Key) => {
            if (onMoveRef.current) {
              const accepted = onMoveRef.current(orig, dest);
              
              // CCT identification mode: always reset board after move attempt
              // Training mode: only reset if move was rejected
              if (modeRef.current === "identification") {
                // Identification (CCT Trainer): snap back after every attempt
                if (cgRef.current) {
                  const currentMovable = getMovable(fenRef.current, draggableRef.current);
                  cgRef.current.set({
                    fen: fenRef.current,
                    turnColor: currentMovable.turnColor,
                    movable: {
                      free: false,
                      color: currentMovable.color,
                      dests: currentMovable.dests,
                    },
                  });
                }
                if (accepted) {
                  clearAnnotations();
                }
              } else {
                // Training mode: only reset if move was rejected
                if (!accepted && cgRef.current) {
                  const currentMovable = getMovable(fenRef.current, draggableRef.current);
                  cgRef.current.set({
                    fen: fenRef.current,
                    turnColor: currentMovable.turnColor,
                    movable: {
                      free: false,
                      color: currentMovable.color,
                      dests: currentMovable.dests,
                    },
                  });
                }
                if (accepted) {
                  clearAnnotations();
                }
              }
            }
          },
        },
      },
      lastMove: lastMove as [Key, Key] | undefined,
      animation: { enabled: animateMove, duration: 250 },
      draggable: { enabled: draggableRef.current },
      highlight: { lastMove: true, check: true },
      premovable: { enabled: false },
      drawable: {
        enabled: true,
        visible: true,
        defaultSnapToValidMove: true,
        eraseOnClick: false,
        brushes: {
          green: { key: "green", color: "rgba(255, 170, 0, 0.85)", opacity: 1, lineWidth: 10 },
          yellow: { key: "yellow", color: "rgba(255, 200, 0, 0.85)", opacity: 1, lineWidth: 10 },
          red: { key: "red", color: "rgba(220, 50, 50, 0.85)", opacity: 1, lineWidth: 10 },
          blue: { key: "blue", color: "#003088", opacity: 1, lineWidth: 10 },
        },
      },
    };

    cgRef.current = Chessground(containerRef.current, config);

    const el = containerRef.current;
    const noMenu = (e: MouseEvent) => e.preventDefault();
    // Chessground draws right-click circles and arrows by itself and keeps the
    // event from going any further, so it is caught on its way in.
    const reportMark = (e: MouseEvent) => {
      const square = e.button === 2 ? getSquareFromEvent(e) : null;
      if (square) onSquareMarkedRef.current?.(square);
    };
    // Chessground remembers where the board is and only looks again after a
    // scroll or a resize. When a text above it gets shorter, taps would land on
    // the wrong square.
    const lookAgain = () => cgRef.current?.state.dom.bounds.clear();

    el.addEventListener("contextmenu", noMenu);
    el.addEventListener("mouseup", reportMark, true);
    el.addEventListener("mousedown", lookAgain, true);
    el.addEventListener("touchstart", lookAgain, { capture: true, passive: true });

    return () => {
      el.removeEventListener("contextmenu", noMenu);
      el.removeEventListener("mouseup", reportMark, true);
      el.removeEventListener("mousedown", lookAgain, true);
      el.removeEventListener("touchstart", lookAgain, { capture: true });
      if (cgRef.current) {
        cgRef.current.destroy();
        cgRef.current = null;
      }
    };
    // Re-initialize on key prop changes (puzzle.id used as key on ChessBoard)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update board when fen/draggable/orientation/lastMove changes
  useEffect(() => {
    if (!cgRef.current) return;
    const movable = getMovable(fen, draggable);
    cgRef.current.set({
      fen,
      orientation,
      turnColor: movable.turnColor,
      movable: {
        free: false,
        color: movable.color,
        dests: movable.dests,
      },
      lastMove: lastMove as [Key, Key] | undefined,
      animation: { enabled: !disableAnimation, duration: 250 },
      draggable: { enabled: draggable },
    });
  }, [fen, draggable, lastMove, orientation, disableAnimation]);

  // Apply programmatic arrows (autoShapes don't interfere with user-drawn annotations)
  useEffect(() => {
    if (!cgRef.current) return;
    const shapes = (!customArrows || customArrows.length === 0)
      ? []
      : customArrows.map((a) => {
          // Chessground draws a circle on `orig` when `dest` is absent, and an
          // arrow when both are present. Callers can request a single-square
          // highlight by passing from === to.
          if (a.from === a.to) {
            return { orig: a.from as Key, brush: a.brush || "red" };
          }
          return { orig: a.from as Key, dest: a.to as Key, brush: a.brush || "red" };
        });
    cgRef.current.setAutoShapes(shapes);
    // Chessground's internal debounced redraw can get stuck so the SVG layer
    // doesn't update — force a synchronous redraw to make autoShapes visible.
    const apiWithState = cgRef.current as unknown as { state?: { dom?: { redrawNow?: (skipSvg?: boolean) => void } } };
    apiWithState.state?.dom?.redrawNow?.(false);
    // Re-apply movable after setting auto shapes to ensure dragging still works
    const movable = getMovable(fenRef.current, draggableRef.current);
    cgRef.current.set({
      movable: { free: false, color: movable.color, dests: movable.dests },
      draggable: { enabled: draggableRef.current },
    });
  }, [customArrows]);

  return (
    <div
      data-fen={fen}
      data-board="chess-tactics-trainer"
      style={{
        width: boardWidth,
        height: boardWidth,
        position: "relative",
        userSelect: "none",
      }}
    >
      <div
        ref={containerRef}
        className="cg-wrap"
        style={{ width: "100%", height: "100%" }}
      />
    </div>
  );
}
