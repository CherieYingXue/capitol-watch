import type { Chamber, Item } from "../types";
import { detectMediaCategory, enrich, fetchText, parseRss, type RssEntry, safeUrl, stripHtml, truncate } from "./util";

export interface FeedDef {
  id: string;
  name: string;
  url: string;
  kind: "official" | "media";
  chamber?: Chamber;
  committee?: string;
  limit?: number;
  maxAgeDays?: number;
  /** Used when the primary feed fails or returns nothing. */
  fallbackUrl?: string;
}

const gnews = (q: string) =>
  `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:7d`)}&hl=en-US&gl=US&ceid=US:en`;

/** Bing News RSS ignores boolean operators, so backups take a plain keyword query. */
const bing = (q: string) => `https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss&qft=interval%3d%228%22`;

export const FEEDS: FeedDef[] = [
  { id: "ccp-committee", name: "House Select Committee on China", url: "https://selectcommitteeontheccp.house.gov/rss.xml", kind: "official", chamber: "House", committee: "House Select Committee on China" },
  { id: "house-wm", name: "House Ways and Means Committee", url: "https://waysandmeans.house.gov/feed/", kind: "official", chamber: "House", committee: "House Ways and Means" },
  { id: "house-homeland", name: "House Homeland Security Committee", url: "https://homeland.house.gov/feed/", kind: "official", chamber: "House", committee: "House Homeland Security" },
  { id: "house-approps", name: "House Appropriations Committee", url: "https://appropriations.house.gov/rss.xml", kind: "official", chamber: "House", committee: "House Appropriations", maxAgeDays: 90 },
  { id: "speaker", name: "Office of the Speaker", url: "https://www.speaker.gov/feed/", kind: "official", chamber: "House" },

  { id: "politico", name: "Politico – Congress", url: "https://rss.politico.com/congress.xml", kind: "media" },
  { id: "thehill-house", name: "The Hill – House", url: "https://thehill.com/homenews/house/feed/", kind: "media", chamber: "House" },
  { id: "thehill-senate", name: "The Hill – Senate", url: "https://thehill.com/homenews/senate/feed/", kind: "media", chamber: "Senate" },
  { id: "rollcall", name: "Roll Call", url: "https://rollcall.com/feed/", kind: "media", limit: 40 },
  { id: "gn-china", name: "News search: Congress & China", url: gnews('(congress OR senate OR "house committee") (china OR ccp OR beijing OR taiwan)'), kind: "media", limit: 30, fallbackUrl: bing("congress china") },
  { id: "gn-ccp-committee", name: "News search: Select Committee on China", url: gnews('"select committee" china OR ccp'), kind: "media", limit: 15, fallbackUrl: bing("select committee china") },
  { id: "gn-hearings", name: "News search: committee hearings", url: gnews('"committee hearing" (senate OR house)'), kind: "media", limit: 25, fallbackUrl: bing("senate house committee hearing") },
  { id: "gn-key-committees", name: "News search: key national-security committees", url: gnews('"Oversight Committee" OR "Foreign Relations Committee" OR "Foreign Affairs Committee" OR "Armed Services Committee" OR "Intelligence Committee"'), kind: "media", limit: 25, fallbackUrl: bing("armed services foreign relations intelligence committee") },
  { id: "gn-investigations", name: "News search: congressional investigations", url: gnews('congressional investigation OR subpoena "committee"'), kind: "media", limit: 20, fallbackUrl: bing("congressional investigation subpoena") },
  { id: "gn-appointments", name: "News search: committee chairs & assignments", url: gnews('("ranking member" OR "committee chair" OR "committee assignments" OR gavel) congress'), kind: "media", limit: 20, fallbackUrl: bing("committee chair ranking member congress") },
  { id: "gn-nominations", name: "News search: Senate confirmations", url: gnews('senate (confirms OR "confirmation hearing" OR nominee)'), kind: "media", limit: 20, fallbackUrl: bing("senate confirms nominee") },
];

function cleanGoogleTitle(title: string, source?: string): string {
  if (source && title.endsWith(` - ${source}`)) return title.slice(0, -(source.length + 3));
  return title.replace(/\s+-\s+[^-]{2,60}$/, "");
}

function unwrapBingLink(link: string): string {
  try {
    const u = new URL(link);
    if (u.hostname.endsWith("bing.com") && u.searchParams.get("url")) return u.searchParams.get("url")!;
  } catch {
    /* fall through */
  }
  return link;
}

async function loadEntries(def: FeedDef): Promise<{ entries: RssEntry[]; url: string }> {
  try {
    const entries = parseRss(await fetchText(def.url));
    if (entries.length > 0 || !def.fallbackUrl) return { entries, url: def.url };
  } catch (err) {
    if (!def.fallbackUrl) throw err;
    console.warn(`${def.name}: ${(err as Error).message}; using Bing News backup`);
  }
  return { entries: parseRss(await fetchText(def.fallbackUrl)), url: def.fallbackUrl };
}

export async function fetchFeed(def: FeedDef, now: Date): Promise<Item[]> {
  const { entries, url } = await loadEntries(def);
  const maxAge = (def.maxAgeDays ?? (def.kind === "official" ? 45 : 10)) * 86400000;
  const isGoogle = url.includes("news.google.com");
  const isBing = url.includes("bing.com");

  return entries
    .filter((e) => e.title && e.link)
    .filter((e) => !e.pubDate || now.getTime() - Date.parse(e.pubDate) <= maxAge)
    .slice(0, def.limit ?? 30)
    .map((e) => {
      const title = isGoogle ? cleanGoogleTitle(e.title, e.sourceName) : e.title;
      const summary = isGoogle ? undefined : truncate(stripHtml(e.description), 320) || undefined;
      const link = isBing ? unwrapBingLink(e.link) : e.link;
      let category = detectMediaCategory(title, summary);
      if (def.kind === "official" && category === "news") category = "statement";
      return enrich({
        id: `${def.id}-${isBing ? link : e.guid || e.link}`,
        title,
        url: safeUrl(link),
        summary,
        date: e.pubDate ?? now.toISOString(),
        chamber: def.chamber,
        category,
        committee: def.committee,
        source: (isGoogle || isBing) && e.sourceName ? e.sourceName.replace(/ on MSN$/, "") : def.name,
        sourceKind: def.kind,
      });
    });
}
