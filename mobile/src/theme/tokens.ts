export const colors = {
  bg: '#070913',
  bgSubtle: '#0C101D',
  surface: '#101625',
  surfaceElevated: '#192137',
  surfacePressed: '#202C46',

  border: 'rgba(255, 255, 255, 0.08)',
  borderStrong: 'rgba(255, 255, 255, 0.14)',

  text: '#FAFAFA',
  textSecondary: '#AFBAD1',
  textMuted: '#8693AF',

  accent: '#99C7FF',
  accentSoft: 'rgba(137, 184, 255, 0.14)',
  accentBorder: 'rgba(137, 184, 255, 0.34)',

  ctaBg: '#A7C8FF',
  ctaText: '#081328',

  success: '#34D399',
  successSoft: 'rgba(52, 211, 153, 0.14)',
  warning: '#F59E0B',
  warningSoft: 'rgba(245, 158, 11, 0.14)',
  danger: '#F87171',
  dangerSoft: 'rgba(248, 113, 113, 0.14)',
  dangerBorder: 'rgba(248, 113, 113, 0.32)',
  info: '#38BDF8',
  infoSoft: 'rgba(56, 189, 248, 0.14)',
} as const;

export const space = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  pill: 999,
} as const;

export const type = {
  title: {
    fontSize: 23,
    fontFamily: 'SpaceGrotesk',
    fontWeight: '700' as const,
    letterSpacing: -0.35,
    color: colors.text,
  },
  section: {
    fontSize: 12,
    fontWeight: '700' as const,
    letterSpacing: 0.7,
    textTransform: 'uppercase' as const,
    color: colors.textMuted,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
    color: colors.text,
  },
  meta: {
    fontSize: 12,
    color: colors.textSecondary,
  },
} as const;
