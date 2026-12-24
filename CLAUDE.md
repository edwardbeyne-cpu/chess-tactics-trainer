# Chess Tactics Trainer — Developer Context

@AGENTS.md

## What this is
A chess tactics trainer in the spirit of the Woodpecker Method. The owner's vision:

1. Connect a Chess.com profile and analyse its games.
2. Build a set of 200 puzzles at or just above the player's level.
3. Train in blocks of 50. Every puzzle mastered in under 10 seconds unlocks the next block.
4. Spaced repetition on every mastered puzzle.
5. A hint, and an in-depth study panel, when stuck.

Judge new work against that list. It is a personal app today and may become a paid product, so don't hardcode a player.

## Stack
Next.js 16 (App Router), React 19, TypeScript, chess.js, chessground, Stockfish WASM in a web worker, Vitest. Inline styles, dark theme. No backend, no accounts: everything is in localStorage.

## Commands
- `npm run dev`, `npm run build`, `npm run lint`
- `npm test` — training rules, profile, backup
- `npx tsc --noEmit`

## Deployment
- Live: chesstacticstrainer.com, on Vercel project **`chess-tactics-trainer-v2`** in team **`home-help-navigators`** (checked 2026-12-24). `chess-tactics-trainer` is an unused twin, and the personal Vercel scope has no projects.
- Pushing does not deploy: the project has no Git link. Link the checkout once with `vercel link --yes --scope home-help-navigators --project chess-tactics-trainer-v2`, then run `vercel --prod --yes`.
- The app reads no environment variables. The Stripe, Supabase, Rewardful and Anthropic ones still set in Vercel are leftovers.
- Supabase login and sync were tried on the unmerged branch `claude/keen-yonath` (April 2026).

## How it fits together
```
ProfileGate            asks for a Chess.com username, then renders the app
lib/profile.ts         username, ratings, starting level (peak puzzle rating − 100)
lib/analysis-runner.ts one analysis at a time, progress, other-tab and crash handling
lib/game-analysis.ts   checks every move of the last 50 games with Stockfish
lib/woodpecker.ts      sets, blocks, reviews, difficulty: all training rules live here
lib/stockfish-client.ts StockfishClient (batch) and LiveEngine (study panel)
lib/backup.ts          full backup and restore
lib/rating-history.ts  Chess.com rating over time, rebuilt from public game archives

/app/training          WoodpeckerTrainer → TacticBoard, StockfishAnalysis (study panel)
/app/training-plan     Progress → ImprovementCharts (mastered, puzzle rating, Chess.com rating on one timeline)
/app/settings          Settings, including links to the extra tools
```
Extra tools (Threat Detection, Drill Tactics, Custom Puzzles, Tools, Dashboard) are off the menu and linked from Settings. `TrainingSession.tsx`, `TrainingPlan.tsx` and `lib/fsrs.ts` belong to the older design; only the extra tools use them.

## Training rules
- Mastered: a clean solve (no hint, not a retry) under 10 seconds. Calculation sets: any clean solve.
- Reviews 1, 3, 7 and 21 days after mastering, served before new practice. A miss, hint or slow solve sends the puzzle back to practice. After the fourth review it is learned.
- Opening the study panel before solving counts as a miss: it shows the answer.
- Set 1 is built after the game analysis finishes. Missed chances from later analyses replace untried puzzles in the current set.

## Gotchas
1. **Never import `@/data/lichess-puzzles` at the top level** of anything Training uses. It is ~3 MB. Use `await import()` inside a function.
2. **Read before you write.** Call `loadStore()` right before changing training data, or a second tab's progress is overwritten.
3. **`saveStore` returns false when storage is full.** Tell the player; don't swallow it.
4. **Old saved data must keep working.** New fields on sets and puzzles are optional and filled in by `reconcile()` in `lib/woodpecker.ts`.
5. **Bump `ANALYSIS_VERSION`** when the analysis method changes, so stored results are redone.
6. **Lichess convention:** `fen` is before the opponent's move `moves[0]`; the player's solution starts at `moves[1]`.
7. **Chess.com API:** lowercase usernames, no custom `User-Agent` header (mobile Safari blocks it). It publishes only the highest and lowest puzzle rating, not the current one.
8. localStorage is unavailable during server rendering: read it in an effect or behind a `typeof window` check.
