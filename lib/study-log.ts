/**
 * What helps to study a missed puzzle later: the wrong move that was played,
 * and when a puzzle was last studied. In the training sets the wait after
 * studying is saved on the puzzle itself (see markStudied in lib/woodpecker.ts).
 *
 * This stays on the device. Losing it costs an explanation, never progress.
 */

const KEY = "ctt_study";
const KEEP = 600;

interface StudyLog {
  version: 1;
  /** Puzzle id → the line on the board up to and including the wrong move, UCI. The newest last. */
  tried: Array<[id: string, moves: string[]]>;
  /** Puzzle id → when it was last studied. */
  studied: Array<[id: string, at: number]>;
}

const isMoves = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((m) => typeof m === "string" && /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(m));
const pairs = <T>(v: unknown, ok: (x: unknown) => x is T): Array<[string, T]> =>
  Array.isArray(v) ? v.filter((p): p is [string, T] => Array.isArray(p) && typeof p[0] === "string" && ok(p[1])) : [];

function load(): StudyLog {
  let saved: Partial<StudyLog> | null = null;
  try { saved = typeof window === "undefined" ? null : JSON.parse(localStorage.getItem(KEY) ?? "null"); } catch { /* damaged: start over */ }
  return { version: 1, tried: pairs(saved?.tried, isMoves), studied: pairs(saved?.studied, (n): n is number => Number.isFinite(n)) };
}

function save(log: StudyLog): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...log, tried: log.tried.slice(-KEEP), studied: log.studied.slice(-KEEP) }));
  } catch { /* full: only an explanation is lost */ }
}

export function rememberTried(id: string, moves: string[]): void {
  if (!isMoves(moves)) return;
  const log = load();
  save({ ...log, tried: [...log.tried.filter(([x]) => x !== id), [id, moves]] });
}

/** The last wrong try at each puzzle. */
export function triedMoves(): Map<string, string[]> {
  return new Map(load().tried);
}

export function rememberStudied(id: string): void {
  const log = load();
  save({ ...log, studied: [...log.studied.filter(([x]) => x !== id), [id, Date.now()]] });
}

export function studiedAt(): Map<string, number> {
  return new Map(load().studied);
}

/**
 * What to study first: what was not looked at since it was missed, the most
 * missed at the top. Then the rest, the longest ago first, so that a study
 * session goes on where the last one stopped.
 */
export function studyOrder<T extends { id: string; misses: number; lastAt: number }>(list: T[], studied = studiedAt()): T[] {
  const seen = (x: T) => { const at = studied.get(x.id) ?? 0; return at >= x.lastAt ? at : 0; };
  return [...list].sort((a, b) => seen(a) - seen(b) || b.misses - a.misses || b.lastAt - a.lastAt);
}
