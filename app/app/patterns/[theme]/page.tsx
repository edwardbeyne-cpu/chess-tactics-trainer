import PatternDetail from "@/components/PatternDetail";
import patterns from "@/data/patterns";

const compact = (s: string) => s.toLowerCase().replace(/[\s_]/g, "");

/**
 * Every spelling PatternDetail understands, in lower case only: two files that
 * differ in capitals would overwrite each other when built on a Mac. The host
 * redirects older links such as /app/patterns/backRankMate.
 */
export function generateStaticParams() {
  const known = patterns.flatMap((p) => [p.name, ...p.themes].map(compact));
  return [...new Set(known)].map((theme) => ({ theme }));
}

export const dynamicParams = false;

export default function PatternDetailPage() {
  return <PatternDetail />;
}
