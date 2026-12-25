# Hosting on AWS

The site is plain files in a private S3 bucket, served by CloudFront. A small Lambda
behind `/api/sync/*` with one DynamoDB table keeps devices in step. Everything is in
one CloudFormation stack in us-east-2, the Region AWS gave this project, in an AWS account that
holds nothing else. Only the certificate for the domain is in us-east-1, where CloudFront needs it.

| File | What it is |
| --- | --- |
| `site.template.yaml` | the whole stack |
| `../../scripts/deploy-aws.sh` | deploy, rollback, list uploads, request the certificate (`--dry-run` contacts nobody) |
| `puzzles.template.yaml`, `puzzles/` | keeps the Lichess puzzles and picks the ones for the drills |
| `smoke-test.mjs` | asks a live address for one of everything |
| `local/` | imitation of S3 and CloudFront: `npm start` serves it, `npm run check:site` tests every page in Chrome |

Progress is stored in the browser under the address `https://chesstacticstrainer.com`.
Moving the hosting does not touch it, because the address stays the same. Still,
**download a full backup (Settings, Backup) on every device before the DNS switch.**

## 1. Set up a computer (once)

1. Install the [AWS command line](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html),
   version 2.32 or newer, and sign in: `aws login --profile chess-trainer`. This lasts up to 12 hours.
2. `cp infra/aws/deploy.env.example infra/aws/.env` and fill it in. Git ignores the file.
   The account id is at the top right of the AWS console. The deploy script refuses to
   work with any other account.

The project is on AWS's Free plan until **2027-06-24**, or until its $100 credit is used up. Upgrade to
the Paid plan before that (AWS Settings, Billing): otherwise AWS closes the account, and erases it 90 days later.
Billing, spend limits and team members are at [settings.aws.com](https://settings.aws.com/).

The budget alert is part of the stack: an email at 50% and 100% of $5 a month, and when
the forecast passes it. It warns; it does not stop anything.

## 2. First deploy, without the domain

```bash
scripts/deploy-aws.sh deploy --dry-run   # look first
scripts/deploy-aws.sh deploy             # about ten minutes the first time
```

It runs the tests, builds, checks every page in Chrome, creates the stack, uploads, and
tests the result. At the end it prints an address like `https://d1234.cloudfront.net`.

A brand-new account may be told that it "must be verified before you can add new CloudFront
resources". Only AWS Support can lift that: open a free account case and paste the message.

If the very first run fails, the stack ends up as `ROLLBACK_COMPLETE` and has to be deleted
in the CloudFormation console before trying again. An empty bucket and table may stay behind,
because the stack never deletes those by itself. They can be removed by hand.

## 3. Try it next to Vercel

The cloudfront.net address has its own, empty storage. Train there only to test; to see real
data, restore a backup file. Check on the laptop, the Mac mini and the phone:

- sign in, train a few puzzles, open the study panel (the chess engine), look at Progress
- reload on a page, use the back button, open an old bookmark
- the browser console shows no red lines

## 4. Switch the domain

**Write down the current DNS records first** (Namecheap, Domain List, Manage, Advanced DNS;
a screenshot is fine). They are the way back.

The bare domain cannot use a normal CNAME. The two ways around that:

| | Namecheap ALIAS record | Move DNS to Route 53 |
| --- | --- | --- |
| Cost | none | $0.50 a month |
| Email forwarding | keeps working untouched | Namecheap offers it only on its own DNS, so it would probably stop |
| Work | two records | all records copied, name servers changed, up to 48 hours |
| Drawback | visitors may be sent to a CloudFront location near Namecheap rather than near them; TTL is 1 or 5 minutes | another moving part |

**Use the ALIAS record.** Route 53 only makes sense if email forwarding moves elsewhere too.

1. **Certificate.** `scripts/deploy-aws.sh certificate` prints two CNAME
   records. Add them under Advanced DNS and keep them: AWS renews the certificate with them.
   Namecheap adds the domain by itself, so shorten the names:
   `_abc.chesstacticstrainer.com.` becomes `_abc`, and `_def.www.chesstacticstrainer.com.` becomes
   `_def.www`. If the domain has a CAA record, it must allow `amazon.com`. The script waits; Ctrl-C is safe.
2. **Let CloudFront answer for the domain.** `DOMAIN_STAGE=on scripts/deploy-aws.sh deploy`.
   Visitors still go to Vercel. Test the new side first, with your own cloudfront.net address:
   ```bash
   curl -I --connect-to chesstacticstrainer.com:443:d1234.cloudfront.net:443 https://chesstacticstrainer.com/app/training
   ```
3. **Deploy the same version to Vercel**, so both sides know how to move progress from www (see 6).
4. **www first.** Replace the `www` CNAME with one to `d1234.cloudfront.net`. Wait, open www, check.
5. **Then the bare domain.** Remove the `A` record for `@` and add an ALIAS record: host `@`,
   value `d1234.cloudfront.net`, TTL 1 minute (5 minutes later on).
6. **Leave alone:** Mail Settings (Email Forwarding), the MX records and the TXT record starting
   with `v=spf1`. Afterwards send yourself a test email.
7. Run `node infra/aws/smoke-test.mjs https://chesstacticstrainer.com`, then open the app on every
   device and look at the number of mastered puzzles. A tab that was open during the switch needs a reload.

**Way back:** put the old records back. Vercel takes over again within minutes. Keep the Vercel
project and its domains for at least two weeks. Its certificate cannot renew while DNS points to
AWS, so after a longer time expect a short wait for a new one.

## 5. Everyday use

```bash
scripts/deploy-aws.sh deploy      # new version
scripts/deploy-aws.sh rollback    # put the previous upload back (again: swaps them back)
scripts/deploy-aws.sh releases    # list uploads; rollback <name> picks one
```

If a deploy or a rollback breaks off half-way, visitors may get a mix of two versions. Run it
again. Or run `rollback`: after a broken deploy it puts the last good version back. Uploads that
`releases` marks as incomplete cannot be made live.

Settings that are not given keep their value, so `DOMAIN_STAGE` is only needed when it changes.
A rollback covers the site files. The sync code and the data in the table are left alone.

The sync code only ever goes forward. When a version brings a new kind of synced data, put it on
AWS first and the site on Vercel after that. If something is wrong, go back with `rollback` here
or with the previous deployment on Vercel: older sites work with newer sync code. Don't run
`deploy` from an older checkout. It also puts the older sync code back, which refuses data it
doesn't know, and then linked devices stop sending until the newer code is there again.
(`SYNC_ENTRY=keep` leaves the sync code alone.)

To undo a bad change to the data, restore the table to a point in time (up to 35 days back)
as a new table, in the DynamoDB console.

## 6. www and the bare domain

Browsers keep progress per exact address, and www used to serve the app too. Now, opening www
copies its progress to the bare domain and sends the visitor there:

- Nothing saved on the bare domain yet: the www progress is put in place.
- Something is: it stays as it is. The www progress becomes a separate copy, the player is
  asked which one to use, and can switch either way later under Settings, Saved copies.
- Anything goes wrong: the app opens on www as before and tries again next time.

www's own data is never changed. `https://www.chesstacticstrainer.com/app/settings?stay` opens it
without moving. Do not add a redirect from www to the bare domain in DNS, Vercel or CloudFront:
the browser would then never run the code that brings the progress along.

## 7. The sync code

Every deploy installs `server/sync` (from `lambda.ts`); on a first deploy a placeholder answers 501 until
the code is there. `tests/aws-sync.test.ts` checks that the code and the stack fit together. The app
syncs because `.env.production` sets `NEXT_PUBLIC_SYNC=1`. What the handler can count on:

(While the domain is still on Vercel, `vercel.json` passes `/api/sync/*` on to CloudFront.)

- exports `handler`, payload format 2.0; imports are bundled, `@aws-sdk/*` comes with Lambda
- the table's name in `SYNC_TABLE`; keys `pk` and `sk`, both strings. **Changing the keys later
  means a new table**, so settle this before the first real data.
- may get, batch-get, put, update and delete items in that table; no queries or scans
- items with a time in `forgetAt` (in seconds) are removed after it. Never set it on progress.
- the `Authorization` and `X-Sync-Secret` headers arrive as sent
- **must not answer 403.** CloudFront turns every 403 into the site's 404 page. Use 401.
- `sourceIp` is CloudFront's address, not the player's, so it is no use for limiting anyone
- 10 requests a second at most, 10 seconds and 6 MB per request; a DynamoDB item holds 400 KB

## 8. The drill puzzles

`public/drills/*.json` is picked from the whole Lichess puzzle database, by a function that runs on AWS. The database
itself stays in the site bucket under `puzzles/`, which visitors can't see. No particular computer is needed for it.

```bash
scripts/update-puzzles.sh            # pick again, after changing infra/aws/puzzles/select.mjs
scripts/update-puzzles.sh --fetch    # also get the newest database first; Lichess sends it slowly
```

It is a stack of its own, `chess-trainer-puzzles`. Keeping the database costs about 1 cent a month, a run almost nothing.

## 9. Cost

An estimate from December 2026, in US dollars without tax, for one player on three devices, a few
deploys a week and under 5 GB of traffic. **Check it against the pricing pages** for
[CloudFront](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/), [S3](https://aws.amazon.com/s3/pricing/),
[API Gateway](https://aws.amazon.com/api-gateway/pricing/), [Lambda](https://aws.amazon.com/lambda/pricing/) and
[DynamoDB](https://aws.amazon.com/dynamodb/pricing/on-demand/).

| | a month | why |
| --- | --- | --- |
| CloudFront | 0 | 1 TB, 10 million requests and 2 million function runs are free |
| S3 | under 0.10 | each upload keeps about 20 MB; about 700 file writes per deploy |
| HTTP API, Lambda, logs | under 0.05 | $1 per million API requests; Lambda's first million is free |
| DynamoDB | 0.05 to 1 | $0.625 per million writes **of 1 KB**; backups cost $0.20 per GB |
| Certificate, budget alert | 0 | |
| **Together** | **about 0.20 to 1.20** | plus 0.50 if DNS moves to Route 53 |

DynamoDB depends most on the sync code. Saving 300 KB counts as 300 writes, so doing that after
each of 100 puzzles a day is about 900,000 writes, or $0.56 a month. Storing one small item per
puzzle would make it next to nothing.

## 10. Not proven until it runs on AWS

Tested here: every page, old links, reloads, 404s, the security policy with the real engine and
avatars, moving progress from www, the deploy script against a stand-in `aws` command, and the
template with `cfn-lint`. Only a real deployment can show:

- that AWS accepts the template, and how long it takes
- that S3, CloudFront and API Gateway are really allowed to talk to each other, that the sync key
  arrives, and that the function may read its table (the smoke test checks all three)
- compression, HTTP/3, edge caching and invalidation
- the certificate, the ALIAS record and email after the switch
- Safari on the iPhone. If the app was added to the home screen from www, that icon has its own
  storage. Open it once after the change and compare the number of mastered puzzles before
  removing it, then add the app again from the bare domain.
