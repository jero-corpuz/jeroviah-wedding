import { MasterlistGuest } from './types';
import { RsvpGuestStatusUpdate, RsvpSubmissionPayload } from './masterlist';

/* Server-side checks for POST /api/rsvp. The browser is never trusted: the row sent to the
   Google Sheet is rebuilt here from the masterlist plus a handful of validated fields. */

export const MAX_BODY_BYTES = 8 * 1024;
const MAX_NAME = 120;
const MAX_EMAIL = 254;
const MAX_MSG = 160;
const MAX_COMPANIONS = 30;
const CLANS = ['Team Jero', 'Team Viah', 'Both Players'];

export interface RsvpRequest {
  guestName: string;
  mainContact: string;
  partyId: string;
  email: string;
  regrets: boolean;
  companions: string[];
  clan: string;
  msg: string;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
}

// Google Sheets runs cells that start with = or + as formulas, so guest text may not begin with them
function cleanSheetText(value: unknown): string {
  return cleanText(value).replace(/^[=+\-@\s]+/, '');
}

export function parseRsvpRequest(body: unknown): RsvpRequest | { error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Invalid RSVP.' };
  }
  const rec = body as Record<string, unknown>;

  const guestName = cleanText(rec.guest_name) || cleanText(rec.name);
  const mainContact = cleanText(rec.main_contact);
  const partyId = cleanText(rec.party_id);
  if (!guestName || [guestName, mainContact, partyId].some((v) => v.length > MAX_NAME)) {
    return { error: 'Please select your name from the guest list.' };
  }

  const email = cleanText(rec.email);
  if (email.length > MAX_EMAIL || !/^[a-z0-9_][^\s@<>"',;]*@[^\s@<>"',;]+\.[a-z0-9-]{2,}$/i.test(email)) {
    return { error: 'Please enter a valid email address.' };
  }

  if (rec.attendance !== 'attending' && rec.attendance !== 'regrets') {
    return { error: 'Please choose whether you are attending.' };
  }
  const regrets = rec.attendance === 'regrets';

  const clan = CLANS.find((c) => c === rec.clan);
  if (!clan) return { error: 'Please choose your clan.' };

  const msg = cleanSheetText(rec.msg);
  if (!msg) return { error: 'Please write a short message.' };
  if (msg.length > MAX_MSG) return { error: `Please keep your message under ${MAX_MSG} characters.` };

  const rawCompanions = regrets ? [] : (rec.addedGuests ?? []);
  if (
    !Array.isArray(rawCompanions) ||
    rawCompanions.length > MAX_COMPANIONS ||
    rawCompanions.some((c) => typeof c !== 'string' || c.length > MAX_NAME)
  ) {
    return { error: 'Invalid party members.' };
  }

  return {
    guestName,
    mainContact,
    partyId,
    email,
    regrets,
    companions: rawCompanions.map(cleanText),
    clan,
    msg
  };
}

/** The guest's own party, or null when the masterlist has no such guest in it. */
export function findParty(req: RsvpRequest, masterlist: MasterlistGuest[]): MasterlistGuest | null {
  const matches = masterlist.filter(
    (party) =>
      (!req.partyId || (party.partyId ?? '').toLowerCase() === req.partyId.toLowerCase()) &&
      (!req.mainContact || sameName(party.name, req.mainContact)) &&
      [party.name, ...party.companions].some((n) => sameName(n, req.guestName))
  );
  return matches.length === 1 ? matches[0] : null;
}

/** Builds the row for the sheet using masterlist spellings; null when a companion is not in the party. */
export function buildSubmission(
  req: RsvpRequest,
  party: MasterlistGuest
): RsvpSubmissionPayload | null {
  const members = [party.name, ...party.companions];
  const guestName = members.find((n) => sameName(n, req.guestName));
  if (!guestName) return null;

  const added = new Set<string>();
  for (const companion of req.companions) {
    const member = members.find((n) => sameName(n, companion));
    if (!member || member === guestName) return null;
    added.add(member);
  }
  const addedGuests = [...added];
  const guestCount = addedGuests.length;
  const status = req.regrets ? 'Declined' : 'Confirmed';
  const updates: RsvpGuestStatusUpdate[] = [
    { party_id: party.partyId, guest_name: guestName, status },
    ...addedGuests.map((name) => ({
      party_id: party.partyId,
      guest_name: name,
      status: 'Confirmed' as const
    }))
  ];

  return {
    action: 'update_status',
    partyId: party.partyId,
    party_id: party.partyId,
    main_contact: party.name,
    party: req.regrets
      ? '0P (REGRETS)'
      : guestCount > 0
        ? `${1 + guestCount}P (+${guestCount} ${guestCount === 1 ? 'GUEST' : 'GUESTS'})`
        : '1P (SOLO)',
    name: guestName,
    guest_name: guestName,
    email: req.email,
    attendance: req.regrets ? 'regrets' : 'attending',
    status,
    addedGuests,
    declinedGuests: req.regrets ? [guestName] : [],
    updates,
    guestCount,
    totalPartyCount: req.regrets ? 0 : 1 + guestCount,
    clan: req.clan,
    msg: req.msg
  };
}

/* Best-effort limiter: counts live in this server instance's memory. The allowance is generous
   because many phones on one mobile network or venue Wi-Fi can share an IP address. */
const WINDOW_MS = 10 * 60 * 1000;
const MAX_PER_WINDOW = 20;
const MAX_TRACKED_IPS = 5000;
const hits = new Map<string, { count: number; resetAt: number }>();

export function isRateLimited(ip: string, now = Date.now()): boolean {
  const entry = hits.get(ip);
  if (!entry || now >= entry.resetAt) {
    if (hits.size >= MAX_TRACKED_IPS) {
      for (const [key, value] of hits) if (now >= value.resetAt) hits.delete(key);
      if (hits.size >= MAX_TRACKED_IPS) hits.clear();
    }
    hits.set(ip, { count: 1, resetAt: now + WINDOW_MS });
    return false;
  }
  entry.count++;
  return entry.count > MAX_PER_WINDOW;
}
