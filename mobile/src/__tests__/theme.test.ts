import { PEOPLE_COLORS } from '../services/groupStore';
import { darkTheme, lightTheme, TOUCH, TOUCH_PRIMARY, type Theme } from '../services/theme';

/** Contraste WCAG entre deux couleurs « #rrggbb ». */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5]
      .map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

// Chaque couple [texte, fond] réellement affiché dans les écrans
const PAIRS: Array<[keyof Theme, keyof Theme]> = [
  ['text', 'bg'], ['text', 'surface'], ['text', 'raised'], ['text', 'bubbleMine'], ['text', 'bubbleTheirs'],
  ['textSoft', 'bg'], ['textSoft', 'surface'], ['textSoft', 'bubbleMine'], ['textSoft', 'bubbleTheirs'],
  ['textSoft', 'infoBg'], ['textSoft', 'warnBg'], ['textSoft', 'errorBg'],
  ['textFaint', 'bg'], ['textFaint', 'surface'],
  // Conversation non lue : fond teinté, compteur dans une pastille grise
  ['text', 'infoBg'], ['textFaint', 'infoBg'], ['textSoft', 'border'],
  ['accent', 'bg'], ['accent', 'surface'], ['accent', 'avatar'], ['onAccent', 'accentFill'],
  ['danger', 'bg'], ['danger', 'raised'], ['danger', 'bubbleMine'], ['danger', 'bubbleTheirs'],
  ['ephemeral', 'surface'], ['ephemeral', 'bubbleMine'], ['ephemeral', 'bubbleTheirs'], ['ephemeral', 'warnBg'],
  ['ok', 'bg'],
  // Auteur d'une citation et adresse web dans une bulle
  ['accent', 'bubbleMine'], ['accent', 'bubbleTheirs'],
];

describe.each([['nuit', darkTheme], ['jour', lightTheme]])('mode %s', (_name, theme) => {
  it.each(PAIRS)('%s sur %s : contraste d\'au moins 4,5:1', (fg, bg) => {
    expect(contrast(theme[fg] as string, theme[bg] as string)).toBeGreaterThanOrEqual(4.5);
  });

  // Nom et description d'un membre : dans sa bulle, et dans les infos du groupe
  it.each(theme.people.map((c, i) => [i, c]))('couleur de membre n° %s (%s) : lisible partout', (_i, color) => {
    for (const bg of [theme.bubbleTheirs, theme.bg]) expect(contrast(color as string, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it('une couleur de membre pour chaque rang, toutes différentes', () => {
    expect(new Set(theme.people).size).toBe(PEOPLE_COLORS);
  });
});

it('zones tactiles : 44 pt au moins (Apple)', () => {
  expect(TOUCH).toBeGreaterThanOrEqual(44);
  expect(TOUCH_PRIMARY).toBeGreaterThanOrEqual(TOUCH);
});
