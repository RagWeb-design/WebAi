/**
 * Lecture du fichier robots.txt (conventions standard : groupes User-agent, Allow/Disallow, correspondance
 * la plus longue, jokers `*` et `$`). L'auditeur respecte ces règles : un site qui nous interdit l'accès n'est
 * pas analysé, et cela n'est jamais présenté comme un défaut du site.
 */

interface Rule {
  allow: boolean;
  pattern: string;
}

export interface RobotsPolicy {
  /** Faux si aucun robots.txt exploitable : tout est permis. */
  present: boolean;
  groups: { agents: string[]; rules: Rule[] }[];
  sitemaps: string[];
}

export function parseRobots(text: string): RobotsPolicy {
  const groups: RobotsPolicy["groups"] = [];
  const sitemaps: string[] = [];
  let current: { agents: string[]; rules: Rule[] } | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    if (line === "") continue;
    const i = line.indexOf(":");
    if (i === -1) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    const value = line.slice(i + 1).trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (key === "sitemap") sitemaps.push(value);
    else if ((key === "allow" || key === "disallow") && current) current.rules.push({ allow: key === "allow", pattern: value });
  }
  return { present: true, groups, sitemaps };
}

export const EMPTY_ROBOTS: RobotsPolicy = { present: false, groups: [], sitemaps: [] };

function patternMatches(pattern: string, path: string): boolean {
  if (pattern === "") return false;
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const re = new RegExp(`^${body.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}${anchored ? "$" : ""}`);
  return re.test(path);
}

/** Règle applicable à notre identifiant : le groupe le plus spécifique, sinon `*`. La règle la plus longue l'emporte. */
export function isAllowed(policy: RobotsPolicy, userAgent: string, path: string): boolean {
  if (!policy.present) return true;
  const ua = userAgent.toLowerCase();
  const specific = policy.groups.filter((g) => g.agents.some((a) => a !== "*" && a !== "" && ua.includes(a)));
  const groups = specific.length > 0 ? specific : policy.groups.filter((g) => g.agents.includes("*"));
  let best: { allow: boolean; len: number } | null = null;
  for (const g of groups) {
    for (const r of g.rules) {
      if (!patternMatches(r.pattern, path)) continue;
      const len = r.pattern.length;
      if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
    }
  }
  return best ? best.allow : true;
}

/** Vrai si robots.txt interdit TOUT le site à tous les robots (`User-agent: *` + `Disallow: /`). */
export function blocksEntireSite(policy: RobotsPolicy): boolean {
  if (!policy.present) return false;
  return !isAllowed(policy, "some-generic-robot", "/") && !isAllowed(policy, "some-generic-robot", "/index.html");
}
