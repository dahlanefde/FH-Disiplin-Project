export interface SavedWaliChild {
  nis: string;
  pin: string;
  savedAt: string;
}

export interface SavedWaliSession {
  activeNis: string;
  children: SavedWaliChild[];
}

const WALI_SESSION_STORAGE_KEY = 'fh_wali_saved_session_v1';

function normalizeNis(nis: string): string {
  return nis.trim().toLowerCase();
}

function sanitizeSession(raw: unknown): SavedWaliSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as {
    activeNis?: unknown;
    children?: unknown;
  };
  if (!Array.isArray(candidate.children)) return null;

  const seen = new Set<string>();
  const validChildren: SavedWaliChild[] = [];

  for (const item of candidate.children) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const nis = typeof rec.nis === 'string' ? rec.nis.trim() : '';
    const pin = typeof rec.pin === 'string' ? rec.pin.trim() : '';
    if (!nis || !pin) continue;

    const key = normalizeNis(nis);
    if (seen.has(key)) continue;
    seen.add(key);

    validChildren.push({
      nis,
      pin,
      savedAt:
        typeof rec.savedAt === 'string' && rec.savedAt.trim()
          ? rec.savedAt
          : new Date().toISOString(),
    });
  }

  if (validChildren.length === 0) return null;

  const rawActive =
    typeof candidate.activeNis === 'string' ? candidate.activeNis.trim() : '';
  const activeMatch = validChildren.find(
    (c) => normalizeNis(c.nis) === normalizeNis(rawActive)
  );

  return {
    activeNis: activeMatch ? activeMatch.nis : validChildren[0].nis,
    children: validChildren,
  };
}

export function getSavedWaliSession(): SavedWaliSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(WALI_SESSION_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeSession(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveWaliSession(session: SavedWaliSession | null): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = sanitizeSession(session);
    if (!clean) {
      window.localStorage.removeItem(WALI_SESSION_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(
      WALI_SESSION_STORAGE_KEY,
      JSON.stringify(clean)
    );
  } catch {
    // Ignore storage quota or private-mode restriction errors safely
  }
}

export function upsertSavedWaliChild(
  nis: string,
  pin: string,
  setActive = true
): SavedWaliSession | null {
  const cleanNis = nis.trim();
  const cleanPin = pin.trim();
  if (!cleanNis || !cleanPin) return getSavedWaliSession();

  const current = getSavedWaliSession();
  const key = normalizeNis(cleanNis);
  const now = new Date().toISOString();

  const existingChildren = current?.children ?? [];
  const existingIdx = existingChildren.findIndex(
    (c) => normalizeNis(c.nis) === key
  );

  let nextChildren: SavedWaliChild[];
  if (existingIdx >= 0) {
    nextChildren = existingChildren.map((item, idx) =>
      idx === existingIdx
        ? { nis: cleanNis, pin: cleanPin, savedAt: now }
        : item
    );
  } else {
    nextChildren = [
      ...existingChildren,
      { nis: cleanNis, pin: cleanPin, savedAt: now },
    ];
  }

  const nextSession: SavedWaliSession = {
    activeNis: setActive
      ? cleanNis
      : current?.activeNis || nextChildren[0].nis,
    children: nextChildren,
  };

  saveWaliSession(nextSession);
  return nextSession;
}

export function setActiveSavedWaliChild(nis: string): SavedWaliSession | null {
  const current = getSavedWaliSession();
  if (!current) return null;
  const key = normalizeNis(nis);
  const match = current.children.find((c) => normalizeNis(c.nis) === key);
  if (!match) return current;

  const nextSession: SavedWaliSession = {
    activeNis: match.nis,
    children: current.children,
  };
  saveWaliSession(nextSession);
  return nextSession;
}

export function removeSavedWaliChild(nis: string): SavedWaliSession | null {
  const current = getSavedWaliSession();
  if (!current) return null;

  const key = normalizeNis(nis);
  const remaining = current.children.filter((c) => normalizeNis(c.nis) !== key);

  if (remaining.length === 0) {
    clearSavedWaliSession();
    return null;
  }

  const activeStillExists = remaining.some(
    (c) => normalizeNis(c.nis) === normalizeNis(current.activeNis)
  );

  const nextSession: SavedWaliSession = {
    activeNis: activeStillExists ? current.activeNis : remaining[0].nis,
    children: remaining,
  };
  saveWaliSession(nextSession);
  return nextSession;
}

export function clearSavedWaliSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(WALI_SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage restriction errors safely
  }
}
