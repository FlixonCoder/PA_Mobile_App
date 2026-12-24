/**
 * Which app or site is in front. A browser is recognised by its program and a site by the page
 * title, which is checked here and then dropped. Titles are never saved, logged, or sent.
 */
const BROWSERS: Record<string, string> = {
  chrome: 'Chrome', msedge: 'Edge', firefox: 'Firefox', brave: 'Brave', opera: 'Opera', opera_gx: 'Opera GX',
  vivaldi: 'Vivaldi', arc: 'Arc', comet: 'Comet', zen: 'Zen',
};

export const SITES: { id: string; label: string; title: RegExp }[] = [
  { id: 'site:youtube', label: 'YouTube', title: /(^|- )YouTube( -|$)/ },
  { id: 'site:instagram', label: 'Instagram', title: /\bInstagram\b/ },
  { id: 'site:facebook', label: 'Facebook', title: /(^|[|)-] ?)Facebook( -|$)/ },
  { id: 'site:x', label: 'X (Twitter)', title: /(\/ X|(^|\) )X)( -|$)/ },
  { id: 'site:reddit', label: 'Reddit', title: /( : r\/|^Reddit\b|\bReddit( -|$))/ },
  { id: 'site:netflix', label: 'Netflix', title: /\bNetflix\b/ },
  { id: 'site:hotstar', label: 'Hotstar', title: /\b(Jio)?Hotstar\b/i },
  { id: 'site:primevideo', label: 'Prime Video', title: /\bPrime Video\b/ },
  { id: 'site:twitch', label: 'Twitch', title: /(^|- )Twitch( -|$)/ },
  { id: 'site:pinterest', label: 'Pinterest', title: /\bPinterest\b/ },
  { id: 'site:linkedin', label: 'LinkedIn', title: /\| LinkedIn( -|$)/ },
  { id: 'site:discord', label: 'Discord (web)', title: /^(• |\(\d+\) )?Discord\b/ },
];

const NAMES: Record<string, string> = {
  code: 'VS Code', explorer: 'File Explorer', robloxplayerbeta: 'Roblox', robloxstudiobeta: 'Roblox Studio',
  whatsapp: 'WhatsApp', winword: 'Word', excel: 'Excel', powerpnt: 'PowerPoint', windowsterminal: 'Terminal',
  steam: 'Steam', steamwebhelper: 'Steam', discord: 'Discord', spotify: 'Spotify', blender: 'Blender', ...BROWSERS,
};
/** Parts of Windows and Jarvis itself. Never counted and never blocked. */
const SYSTEM = new Set(['', 'jarvis', 'electron', 'lockapp', 'logonui', 'searchhost', 'startmenuexperiencehost',
  'shellexperiencehost', 'textinputhost', 'dwm', 'taskmgr', 'systemsettings', 'consent']);

export interface Front { id: string; label: string }

export function identify(program: string, title: string): Front | null {
  const exe = program.split(/[\\/]/).pop()!.replace(/\.exe$/i, '').toLowerCase();
  if (SYSTEM.has(exe) || (exe === 'explorer' && !title)) return null;
  if (exe in BROWSERS) {
    // Drop the browser's own suffix and tab count so "- Google Chrome" can't hide the site.
    const page = title.replace(/ (?:and \d+ more pages?)?(?: - [^-]+)? [-—] (?:Google Chrome|Microsoft.? Edge|Mozilla Firefox|Brave|Opera|Vivaldi)$/u, '');
    const site = SITES.find(s => s.title.test(page) || s.title.test(title));
    if (site) return { id: site.id, label: site.label };
  }
  return { id: 'app:' + exe, label: NAMES[exe] ?? exe.charAt(0).toUpperCase() + exe.slice(1) };
}
