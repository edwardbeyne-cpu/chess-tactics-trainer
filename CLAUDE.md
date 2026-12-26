# Chess Tactics Trainer — Developer Context

@AGENTS.md

## What this is
A chess tactics trainer in the spirit of the Woodpecker Method. The owner's vision:

1. Connect a Chess.com profile and analyse its games.
2. Build a set of 200 puzzles at or just above the player's level.
3. Train in blocks of 50, always going on to new puzzles. The goal is every one of the 200 mastered in under 10 seconds.
4. Spaced repetition on every mastered puzzle.
5. A hint, and an in-depth study panel, when stuck.

Judge new work against that list. It is a personal app today and may become a paid product, so don't hardcode a player.

## Stack
Next.js 16 (App Router), React 19, TypeScript, chess.js, chessground, Stockfish WASM in a web worker, Vitest. Inline styles, dark theme. No accounts. Everything is in localStorage; optional device sync copies it through a small API (`server/sync`).

## Commands
- `npm run dev`, `npm run build`, `npm run lint`
- `npm test` — training rules, calculation lines, drills, Defend, My Games, profile, backup, sync, AWS files
- `npm run check:site` — every page of the export in real Chrome, under the live security headers
- `npm run sync:dev` — local sync API (see README.md)
- `npx tsc --noEmit`

## Deployment
- Live: chesstacticstrainer.com, on Vercel project **`chess-tactics-trainer-v2`** in team **`home-help-navigators`** (checked 2026-12-24). `chess-tactics-trainer` is an unused twin, and the personal Vercel scope has no projects.
- Pushing does not deploy: the project has no Git link. Link the checkout once with `vercel link --yes --scope home-help-navigators --project chess-tactics-trainer-v2`, then run `vercel --prod --yes`.
- The only setting is `NEXT_PUBLIC_SYNC` in `.env.production`. The Stripe, Supabase, Rewardful and Anthropic variables still set in Vercel are leftovers.
- Supabase login and sync were tried on the unmerged branch `claude/keen-yonath` (April 2026).

## How it fits together
```
ProfileGate            asks for a Chess.com username, then renders the app
lib/profile.ts         username, ratings, puzzle level (rapid rating + 100)
lib/analysis-runner.ts one analysis at a time, progress, other-tab and crash handling
lib/game-analysis.ts   checks every move of the last 50 games with Stockfish
lib/woodpecker.ts      sets, blocks, reviews, difficulty: all training rules live here
lib/line.ts            Calculation: entering a whole line in the head, judging it, the unfinished line (no React; the engine is handed in)
lib/stockfish-client.ts StockfishClient (batch) and LiveEngine (study panel)
lib/speedrun.ts        Speedrun: a run through a whole mastered set, its breaks, and the records
lib/drills.ts          drill types, recommendation, rounds; lib/drill-log.ts keeps every drill attempt
lib/defend.ts          Defend: positions, rounds, judging a move, and what the summary says
lib/moments.ts         My Games: which moves swung a game, what kind of mistake, which moves are right (no engine, no storage)
lib/moment-scan.ts     finds the moments of one game in two engine passes; lib/moment-check.ts judges an unlisted move live
lib/moment-sync.ts     fetches new games and checks them one by one; lib/scan-turn.ts lets one engine scan run at a time
lib/moment-store.ts    ctt_moments: what the engine found; every device works it out itself
lib/moment-log.ts      ctt_moment_log: every attempt; can't be rebuilt, so it syncs
lib/moment-practice.ts schedule, counts and sessions, worked out from the attempts
lib/backup.ts          full backup and restore
lib/rating-history.ts  Chess.com rating over time, rebuilt from public game archives
lib/sync/              device sync: engine.ts runs it, merge.ts has the rules, local.ts reads and writes this browser
server/sync/           the sync API (Lambda and DynamoDB; in memory for local use)
lib/home-address.ts    moves progress from www to the bare domain, once
infra/aws/             the AWS stack and its runbook; scripts/deploy-aws.sh deploys it

/app/training          WoodpeckerTrainer → TacticBoard (speed), LinePractice (calculation), StockfishAnalysis (study panel)
/app/speedrun          Speedrun: a mastered set in one go, for Diamond (linked from Training)
/app/drills            Drills: one tactic at a time, recommended from games and sets
/app/defend            Defend → DefendPractice: see what the opponent threatens, and don't blunder
/app/my-games          MyGames → MomentPractice: the player's own mistakes, redone until mastered
/app/training-plan     Progress → ImprovementCharts (mastered, puzzle rating, Chess.com rating on one timeline)
/app/settings          Settings, including links to the extra tools
```
Extra tools (Threat Detection, Custom Puzzles, Tools, Dashboard) are off the menu and linked from Settings. `TrainingSession.tsx`, `TrainingPlan.tsx` and `lib/fsrs.ts` belong to the older design; only the extra tools use them.

## Training rules
- Mastered: a clean solve (no hint, not a retry) under 10 seconds. Calculation sets: any clean solve.
- "Continue training" only serves puzzles that were never tried (`nextNew()`). Trying all 50 of a block opens the next. Nothing comes round again on the same day: getting it right then is short-term memory.
- Reviews 1, 3, 7 and 21 days after mastering, offered before new puzzles. After the fourth review it is learned.
- "Missed or too slow" (`inMissed()`): a puzzle that was missed (hints count), or took over 10 seconds, waits 3 days and only a solve after that counts. Trying it earlier or studying it starts the 3 days over (`early` in `recordAttempt()`, `markStudied()`). A slow solve is no miss. The number of misses is `attempts - solves`; nothing extra is saved.
- A set is complete, and the next one can be built, once every puzzle is mastered and nothing is left on that list (`allDone()`). It stays complete when something slips later. A calculation set only needs every puzzle tried.
- `giveWait()` brings puzzles from older versions in line. It may only ever raise the stage and the date, or linked devices keep undoing each other.
- Drills work the same way, worked out from the log in `drillStats()`; a round never repeats a puzzle.
- After every miss `Explain` takes the place of the board: what was played, what it cost, how it goes on, what was better. The engine part is worked out live (`lib/why.ts`). Study mode (`StudyMissed`) goes through the Missed list without a clock or a result.
- `ctt_study` (`lib/study-log.ts`) keeps the last wrong moves and when a drill puzzle was studied. It stays on the device.
- Opening the study panel before solving counts as a miss: it shows the answer.
- Set 1 climbs from 250 below the level to 150 above it, in four blocks. Each later set is built for a level 100 to 200 above the last one.
- Set 1 is built after the game analysis finishes. Missed chances from later analyses replace untried puzzles in the current set.

## Calculation
- The player enters the whole line, the opponent's replies too, while the board keeps showing the start (`LinePractice`). Nothing on the screen may tell how long the line is. After "That's my line" the board plays it, and the summary waits for "Next", also after a clean line. No clock.
- `judgeLine()` stops at the first move that is wrong. An own move has to be the puzzle's, a checkmate, or within 5 points of win chance (`NEARLY`). Going back to a position from before is wrong, although the engine still likes it. A reply has to be the puzzle's or as good a defense: it is a miss when it gives away 8 points and 150 centipawns more, or gets mated sooner (mates up to 3 moves; a block that only delays the mate doesn't count). Except for those near mates, the engine takes a longer look (depth 22, 3 seconds) before a reply is called weaker: far ahead, two short looks can differ by more than the limit. When that look stays under depth 20 (a slow phone), it takes 12 points. And the best reply counts for at least what the player has at the end of the puzzle: the engine can overlook the puzzle's idea.
- Away from the puzzle's line the end is a checkmate, as much won as in the puzzle, or as many own moves.
- Without an engine the puzzle decides about own moves. Another reply can't be judged then: no miss, the puzzle's reply is entered and the player goes on.
- A line that is right so far is never a miss: "Right so far. It goes on."
- A hint judges the line first (`findHint()`): it points at the move where the line breaks, or at the player's next move. When there is nothing left to find, it says so and doesn't count.
- `MoveCheck` answers one question at a time. Two searches at once would get each other's answers.
- What a second tap could hit after "That's my line", "Next" or a hint waits 700 ms (`changedAt` in `WoodpeckerTrainer`, `upSince` in `LinePractice`).
- The unfinished line and a used hint are kept in sessionStorage (`ctt_line_draft`), so a reload neither loses the line nor forgives the hint. `ctt_training_kind` remembers Speed or Calculation for the tab.
- The wrong line goes into `ctt_study`. With an even number of moves it ends in a reply the player expected: `Explain` can't show that, see `StudyMissed`.
- "Move the pieces as I go" is `movePieces` in `ctt_puzzle_settings`: the old way, with `TacticBoard`. It changes a puzzle over at once as long as nothing was given away, otherwise the next one. A set with a time limit always uses it.
- New sets run from 150 to 450 above the level, easier to harder. The first five lines are short; after that about one in four has seven moves or more, or the player would know when to stop. Sets from before (400 to 700) stay as they are; `gentlerOffer()` asks once whether to swap the untried puzzles while 10 or fewer were tried.
- `tests/fixtures/lines.json` has real puzzles with the engine's answers.

## Speedrun
- Optional, for a set that is complete: all of it in one go, in a new order, each puzzle under 10 seconds, no help. Perfect is 💎 Diamond. The next set never waits for it, and earlier sets stay open for it.
- A run changes nothing in the set or its reviews. The first slip stops the run once, to go on for the score or start over.
- A finished run is one line in the drill log under the type `speedrun` (set id, score as the rating, clean = perfect), so it syncs without a change on the server. The run that is going on is `ctt_speedrun`, on this device only.
- A pause comes after the puzzle on the board and may last an hour. Leaving with a puzzle on the board costs that puzzle.
- `TacticBoard` with `bare` is only the board: no hint, no study, no scan, no arrows, whatever the settings say.

## Drills
- Separate from the sets: drill attempts never change a set, a review or the puzzle level. Drills skip puzzles that are in a set, and new sets skip puzzles that were drilled.
- Only the attempts are stored (`ctt_drills`). Ratings, accuracy and what to repeat are worked out from them.
- Recommended first: the tactic missed most in the player's games, and the one that goes wrong in the sets more than average.

## Defend
- Two exercises. "Stop the threat": play the move the opponent threatens, then a move that stops it. "What's going on here?": half threats, a quarter wins, a quarter quiet; say which, then play. The kinds must look the same until the first answer: no rating, theme or last move, and no position in check. Material gives them away too (Lichess has hardly any wins for a side that is ahead), so this exercise mostly draws threats with level material (`LEVEL_FIRST`).
- The positions are Lichess puzzles one move earlier, from the side that went wrong. `public/defend/*.json` has the rows (types in `Rows` in `lib/defend.ts`), made by `scripts/build-defend.mjs`.
- Results go into the drill log under the types `defend` and `whatsGoingOn`, so rating, accuracy, the Missed list and its 3 days come out of `drillStats()`, and they sync. The Drills page must leave these two and `speedrun` out. The log only knows whether everything was right, not which question went wrong.
- A move holds when it costs less than 10 points of win chance. Another threat counts when it does two thirds of the damage. The engine checks every unlisted move before it is called wrong. Without an engine the list decides, and a quiet move is let through.
- About half of the wrong moves stop the threat and lose to something else. Only say "doesn't stop it" when the reply is the threat (`failure()`).
- The summary comes after every position, right or wrong, and waits for "Next". A round has the address `/app/defend?round=<exercise>`; after a reload the overview is back.

## My Games
- A moment is a move of the player that cost 15 points of win chance or more (25 in the first six moves), unless it changed nothing. Kinds: blundered material, missed their tactic, missed your tactic, positional slip.
- Solved without help it returns after 1, 3, 7 and 21 days and is then mastered. A miss, a hint, "Show answer" or the study panel puts it on the Missed list: it waits 3 days before a solve counts, and trying it earlier starts that over. A session never repeats a moment. No time limit. Attempts never change the sets or the puzzle level.
- Every move within 5 points of the best is right. A move that is not on the stored list is checked by the engine before it is called wrong.
- A moment is known by its game and ply. Bump `MOMENTS_VERSION` when the method changes: the newest 50 games are checked again and the attempts stay.
- A session has the address `/app/my-games?practice=1`, so Back returns to the overview. It holds nothing else: after a reload the overview is back.
- `tests/fixtures/moments.json` has real positions with the engine's answers. Tune the kinds against it.

## Gotchas
1. **Never import `@/data/lichess-puzzles` at the top level** of anything Training uses. It is ~3 MB. Use `await import()` inside a function.
2. **Read before you write.** Call `loadStore()` right before changing training data, or a second tab's progress is overwritten.
3. **`saveStore` returns false when storage is full.** Tell the player; don't swallow it.
4. **Old saved data must keep working.** New fields on sets and puzzles are optional and filled in by `reconcile()` in `lib/woodpecker.ts`.
5. **Bump `ANALYSIS_VERSION`** when the analysis method changes, so stored results are redone.
6. **Lichess convention:** `fen` is before the opponent's move `moves[0]`; the player's solution starts at `moves[1]`.
7. **Chess.com API:** lowercase usernames, no custom `User-Agent` header (mobile Safari blocks it). It publishes only the highest and lowest puzzle rating, not the current one.
8. **The site is a static export** (`output: "export"`): no server code in pages, no dynamic routes without `generateStaticParams`.
9. **A new field on a puzzle, set or setting must be added to `lib/sync/schema.ts`**, or it stays on one device. The type check catches puzzles and sets. The lists of attempts (`drills`, `moments`) sync by month and are only ever added to. After a change there or in `server/sync`, deploy to AWS first, then to Vercel.
10. **`ctt_sync_*` keys hold the private link.** They never go into a backup, a copy or a log.
11. localStorage is unavailable during server rendering: read it in an effect or behind a `typeof window` check.
12. **Stockfish out of time** ends with a line marked `lowerbound` or `upperbound` that holds only a move or two. `EngineLines` in `lib/stockfish-client.ts` fills it up from the last finished one.

## AWS (the site is moving there)
- Own AWS account for this app only, CLI profile `chess-trainer`. Always pass that profile. Never use another AWS account or its keys for this app.
- The project's Region is us-east-2. CloudFormation and every regional resource go there; only the CloudFront certificate (ACM) is made in us-east-1.
- Show the owner the expected monthly cost and get a yes before creating anything that can cost money.
- Free plan: AWS closes the account on 2027-06-24, or when the credit is used up, unless it is upgraded first.
- help_level for the rules below: MEDIUM. Keep questions and explanations short and in plain language.

<!-- BEGIN AWS Agent Toolkit rules -->
# AWS Guidance for the new AWS experience

This user has signed up for the new AWS experience. This experience lets you sign into AWS using a social provider and requires the following additional context.

Where this guidance conflicts with the project's own instructions, the project's instructions take precedence.

## Context

### Terminology:

- Say "project" instead of "account" — a project contains an AWS account and settings for sharing with other collaborators
- Say "team member" instead of "IAM user" — users are invited by email, not created or federated in IAM
- Say "AWS Settings" when referring to management tasks at [settings.aws.com](https://settings.aws.com/) (project management, billing, team members, spend limits). Users view their actual AWS resources in the AWS Management Console.
- Say "selected Region" when referring to the user's Region — not "home Region"
- The user has a managed IAM experience. This includes a managed service control policies (SCP) and resource control policies (RCP) that govern the use of AWS. They will still need to use IAM to create policies to let services work with each other. If there are questions about the SCPs or RCPs, go to the documentation at https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.html

### Constraints:

- All projects share a single AWS Region determined by the user's contact address. Resources cannot be created in other Regions
- When developing:
  - MUST create all Regional resources in the project's assigned Region
  - You CAN create AWS WAF and Cloudwatch Logs resources in us-east-1 when there are global resources (like a global WAF instance) that require a connection to dependencies in us-east-1. You should not use these for any other reason, because resources in the selected Region will provide lower cost (due to no cross-Region traffic), increased availability (due to no cross-Region traffic), and easier manageability (due to not needing to look in another Region). When you need to do an inventory of resources, you need to look in both the selected Region and us-east-1 for Cloudwatch Logs or WAF resources.
  - MUST NOT attempt to create Lambda, API Gateway, or other Regional resources in any other Region
  - MUST direct users to confirm their Region in AWS Settings > View all projects > Overview > Additional Info > Region. If the user cannot confirm their Region, check in ~/.aws/config
  - MUST NOT use Lambda@Edge — excluded from both Lambda and CloudFront
  - MUST NOT use CloudFormation StackSets — no multi-account or multi-Region deployments
  - MUST NOT attempt cross-Region actions — no cross-Region replication for DynamoDB/S3/RDS, no multi-Region KMS keys
  - MUST NOT use Route 53 cross-Region routing — geolocation, latency-based, and failover routing policies are not available
  - CloudFront is a global service and its actions ARE allowed in `us-east-1`. A user can create a CloudFront distribution pointing to their project-region Lambda function URL or API Gateway. However, Lambda and API Gateway themselves MUST NOT be created in `us-east-1` — they must be in the project Region.
  - Reduced availability in `eu-north-1` specifically: Amazon Rekognition, Amazon Textract, Amazon Personalize, AWS App Runner are not available in that Region.
- IAM permissions for human access are managed by AWS. Don't assign roles to team members unless absolutely necessary
- The user may have a spend limit if they are on the paid plan. The limit that pauses their project if it's exceeded. If resources suddenly become inaccessible, ask if they have a spend limit configured. Only project owners can modify a spend limit.
- When developing:
  - MUST ask about spend limit status if the user reports sudden "Access Denied" errors on operations that previously worked
  - MUST direct users to check spend status in AWS Settings > Billing
  - MUST check if a user has upgraded their account to the paid plan
  - MUST ask the user if they want to clean up the successfully created resources or keep them to reduce cost
- The user sets up billing, creates spend limits, and retrieves and pays invoices in AWS Settings. The user creates budgets and optimizes their costs in the AWS Billing and Cost Management console
- Not all AWS services are available. If a service isn't working, do the following:
  1. Run the command `aws freetier get-account-plan-state`
  2. If accountPlanType": "FREE", check the [Free Tier supported services list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#supported-services-free-tier) next,
  3. If accountPlanType": "PAID", check the [Paid Tier supported services list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#supported-services-paid-plan).
  4. If neither list shows the service, check the [Not supported for this experience list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#unsupported-services). The user will need to activate advanced features to access this service.
- Users can activate advanced AWS services and capabilities for their account.
- For any AWS task or question — building, configuring, migrating, debugging, or operating a service, writing SDK code, authoring CDK/CloudFormation, or answering how a service works — first call `aws___search_documentation` with topic `agent_skills` and load the matching skill with `aws___retrieve_skill`. Do this even when you believe you know the answer: skills carry current service behavior that your training may not. Prefer the skill's guidance over general knowledge. Skip it only for work that does not involve AWS.

### Help level

- help_level (required): LOW, MEDIUM, or HIGH. While a user is building, you MUST ask the user: "How much guidance would you like from me? Low (I only flag security risks), medium (I ask a couple of clarifying questions if something seems off), or high (I explain what I'm doing, suggest alternatives, and flag best practices)."

You CAN update this rule file to save a user's help_level.

Constraints for each level:

**LOW:**

- MUST follow all constraints in this context file
- MUST execute the user’s request without modification
- MUST NOT ask clarifying questions unless the action would create a security vulnerability
- MUST NOT suggest alternatives or improvements

**MEDIUM:**

- MUST execute the user's request
- MAY ask up to two clarifying questions per task if the request has an ambiguity or a potential issue
- MUST NOT repeat a question or suggestion the user has already dismissed
- MUST NOT explain trade-offs or alternatives unless the user asks

**HIGH:**

- MUST explain what each step does and why before executing it
- MUST suggest alternatives when a better approach exists
- MUST flag best practices and explain trade-offs
- MUST still execute the user's choice if they disagree with a suggestion
<!-- END AWS Agent Toolkit rules -->
