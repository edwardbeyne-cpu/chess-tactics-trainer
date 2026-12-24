/** The private link that joins devices: random, and only ever in the part after "#". */

import type { Credentials } from "./api";

/** 128 bits to name the profile, 256 bits to prove it is yours. */
const PROFILE_BYTES = 16;
const SECRET_BYTES = 32;
const LINK = /(?:^|#)([\w-]{22})\.([\w-]{43})$/;

export const SYNC_ENABLED = process.env.NEXT_PUBLIC_SYNC === "1";

function randomText(bytes: number): string {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const newCredentials = (): Credentials => ({ profile: randomText(PROFILE_BYTES), secret: randomText(SECRET_BYTES) });
export const newSecret = (): string => randomText(SECRET_BYTES);
export const newDeviceName = (): string => `d_${randomText(9)}`;
export const newEpochId = (): string => randomText(9);

/** What follows "#" is never sent to a server, so it stays out of every access log. */
export function linkUrl(who: Credentials): string {
  return `${window.location.origin}/app/link#${who.profile}.${who.secret}`;
}

/** Reads a whole link or just the part after "#". */
export function parseLink(text: string): Credentials | null {
  const match = LINK.exec(text.trim());
  return match ? { profile: match[1], secret: match[2] } : null;
}
