This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Device sync

Lets one player train on several devices with the same progress. Off unless the site is built with `NEXT_PUBLIC_SYNC=1`.

Locally, with a server that keeps everything in memory:

```bash
npm run sync:dev
NEXT_PUBLIC_SYNC=1 SYNC_DEV_API=http://127.0.0.1:4320 npm run dev
```

In production the browser calls `/api/sync/*` on the site's own address. `server/sync/lambda.ts` is the Lambda entry point (it needs bundling) and expects:

- `SYNC_TABLE`: a DynamoDB table with string keys `pk` and `sk`, and time to live on `forgetAt`. The function needs `GetItem`, `BatchGetItem`, `PutItem`, `UpdateItem` and `DeleteItem` on it.
- `SYNC_BEHIND_CLOUDFRONT=1` only if nothing but CloudFront can reach the function, with `CloudFront-Viewer-Address` forwarded.
- A path in front of it that allows POST, does not cache, and passes on the headers `X-Sync-Secret`, `Content-Encoding` and `Accept-Encoding`. Do not log `X-Sync-Secret`.

The rules for combining two devices are in `lib/sync/merge.ts`. After changing them, run `SYNC_SEEDS=40 npx vitest run tests/sync-devices.test.ts`.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
