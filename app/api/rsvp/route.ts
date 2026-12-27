import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  normalizeSheetUrl,
  parseMasterlistPayload,
} from "@/lib/arcade/masterlist";
import {
  buildSubmission,
  findParty,
  isRateLimited,
  MAX_BODY_BYTES,
  parseRsvpRequest,
} from "@/lib/arcade/rsvpValidation";
import { MasterlistGuest } from "@/lib/arcade/types";

const LIST_ERROR = "The guest list is unavailable right now. Please try again in a moment.";
const SAVE_ERROR = "Your RSVP could not be saved. Please try again in a moment.";

function stripOuterQuotes(value: string): string {
  return value.trim().replace(/^["']|["']$/g, "").trim();
}

function getServerMasterlistUrl(): string {
  const configured =
    process.env.MASTERLIST_URL ||
    process.env.NEXT_PUBLIC_MASTERLIST_URL ||
    "";
  const cleaned = stripOuterQuotes(configured);
  return cleaned ? normalizeSheetUrl(cleaned) : "";
}

function getServerRsvpSubmitUrl(): string {
  const configured =
    process.env.RSVP_SUBMIT_URL ||
    process.env.NEXT_PUBLIC_RSVP_SUBMIT_URL ||
    "";
  const cleaned = stripOuterQuotes(configured);
  if (cleaned) return cleaned;

  const masterlistUrl = getServerMasterlistUrl();
  if (masterlistUrl.includes("script.google.com/macros/")) {
    return masterlistUrl;
  }
  return "";
}

// Setup details go to the server log only; guests get a generic message
async function loadMasterlistText(): Promise<string> {
  const targetUrl = getServerMasterlistUrl();
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return readFile(path.join(process.cwd(), "public", "masterlist.json"), "utf8");
  }
  const res = await fetch(targetUrl, {
    cache: "no-store",
    redirect: "follow",
    headers: {
      Accept: "application/json, text/plain, */*",
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) {
    throw new Error(
      res.status === 404
        ? "Apps Script URL returned HTTP 404. Update MASTERLIST_URL & RSVP_SUBMIT_URL in Netlify Environment Variables to your active /exec URL and redeploy."
        : res.status === 401 || res.status === 403
          ? "Apps Script denied access. Deploy with 'Execute as: Me' and 'Who has access: Anyone'."
          : `Failed to fetch masterlist (HTTP ${res.status})`
    );
  }
  return res.text();
}

// Names only change when the couple edits the sheet, so RSVP checks may reuse a recent copy
const GUEST_CACHE_MS = 60_000;
let guestCache: { guests: MasterlistGuest[]; at: number } | null = null;

function rememberGuests(guests: MasterlistGuest[]) {
  if (guests.length > 0) guestCache = { guests, at: Date.now() };
}

export async function GET(request: Request) {
  // Access request.url so Next.js 16 Cache Components treats this route as dynamic request-time.
  const { searchParams } = new URL(request.url);
  const queryFilter = searchParams.get("q")?.trim().toLowerCase() || "";

  try {
    const rawText = await loadMasterlistText();
    const {
      guests: parsed,
      messages: parsedMessages,
      messagesSupported,
    } = parseMasterlistPayload(rawText);
    if (
      parsed.length === 0 &&
      /"data"\s*:\s*\[\s*\{[^}]*""\s*:/.test(rawText)
    ) {
      throw new Error(
        'Apps Script returned rows with empty "" column keys. Ensure headers are in Row 1 (or update doGet(e) to locate the header row).'
      );
    }
    rememberGuests(parsed);
    // Strip any email field so personal contact details are never exposed to the browser
    const sanitized = parsed.map(({ email: _email, ...rest }) => {
      void _email;
      return rest;
    });

    const messages = parsedMessages.map((entry) => ({
      name: entry.name,
      party: entry.party,
      clan: entry.clan,
      msg: entry.msg,
      ...(entry.attendance ? { attendance: entry.attendance } : {}),
      ...(typeof entry.guestCount === "number" ? { guestCount: entry.guestCount } : {}),
      ...(entry.addedGuests && entry.addedGuests.length > 0
        ? { addedGuests: entry.addedGuests }
        : {}),
    }));

    const guests = queryFilter
      ? sanitized.filter(
          (g) =>
            g.name.toLowerCase().includes(queryFilter) ||
            g.companions.some((c) => c.toLowerCase().includes(queryFilter))
        )
      : sanitized;

    return Response.json(
      { guests, messages, messagesSupported },
      {
        headers: {
          "Cache-Control": "no-store, max-age=0",
        },
      }
    );
  } catch (err) {
    console.error("[rsvp] guest list failed:", err);
    return Response.json({ error: LIST_ERROR }, { status: 502 });
  }
}

function reject(error: string, status: number) {
  return Response.json({ error }, { status });
}

export async function POST(request: Request) {
  try {
    // Only this site's own form may post: other sites are refused, and requiring JSON
    // makes browsers ask for cross-site permission that is never granted.
    if (
      request.headers.get("sec-fetch-site") === "cross-site" ||
      !request.headers.get("content-type")?.toLowerCase().startsWith("application/json")
    ) {
      return reject("RSVPs can only be sent from the wedding website.", 403);
    }

    const ip =
      request.headers.get("x-nf-client-connection-ip") ||
      request.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
      "unknown";
    if (isRateLimited(ip)) {
      return reject("Too many RSVPs from this connection. Please try again in 10 minutes.", 429);
    }

    if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
      return reject("RSVP is too large.", 413);
    }
    const bodyText = await request.text();
    if (new TextEncoder().encode(bodyText).length > MAX_BODY_BYTES) {
      return reject("RSVP is too large.", 413);
    }
    let body: unknown;
    try {
      body = JSON.parse(bodyText);
    } catch {
      return reject("Invalid RSVP.", 400);
    }

    const rsvp = parseRsvpRequest(body);
    if ("error" in rsvp) return reject(rsvp.error, 400);

    // The guest must be on the masterlist, and may only answer for their own party
    const cached =
      guestCache && Date.now() - guestCache.at < GUEST_CACHE_MS ? guestCache.guests : null;
    let party = cached ? findParty(rsvp, cached) : null;
    let submission = party ? buildSubmission(rsvp, party) : null;
    if (!submission) {
      let guests: MasterlistGuest[];
      try {
        guests = parseMasterlistPayload(await loadMasterlistText()).guests;
      } catch (err) {
        console.error("[rsvp] guest list failed:", err);
        return reject(LIST_ERROR, 502);
      }
      rememberGuests(guests);
      party = findParty(rsvp, guests);
      if (!party) return reject("That name is not on the guest list.", 403);
      submission = buildSubmission(rsvp, party);
      if (!submission) {
        return reject("You can only confirm guests in your own party.", 403);
      }
    }

    const submitUrl = getServerRsvpSubmitUrl();
    const isTestEmail = submission.email.toLowerCase().endsWith("@example.com");
    if (!submitUrl || isTestEmail) {
      return Response.json({ ok: true, mode: "local" });
    }

    // Mirror core guest fields onto query params as well as JSON body so
    // Apps Script doPost(e) works whether it reads e.postData.contents or e.parameter.
    const upstreamUrl = new URL(submitUrl);
    upstreamUrl.searchParams.set("action", "update_status");
    upstreamUrl.searchParams.set("guest_name", submission.name);
    upstreamUrl.searchParams.set("name", submission.name);
    if (submission.party_id) {
      upstreamUrl.searchParams.set("party_id", submission.party_id);
    }
    if (submission.main_contact) {
      upstreamUrl.searchParams.set("main_contact", submission.main_contact);
    }
    upstreamUrl.searchParams.set("status", submission.status);

    const upstream = await fetch(upstreamUrl.toString(), {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(submission),
      redirect: "follow",
      signal: AbortSignal.timeout(9000),
    });
    const upstreamText = (await upstream.text()).trim();

    if (/^(<!doctype|<html)/i.test(upstreamText)) {
      throw new Error(
        /Script function not found:\s*doPost/i.test(upstreamText)
          ? "Google Apps Script is missing doPost(e) or needs a New Version deployment."
          : "Google Apps Script returned an HTML/login page on POST. Deploy as 'Execute as: Me' and 'Who has access: Anyone'."
      );
    }
    if (!upstream.ok) {
      throw new Error(`Apps Script returned HTTP ${upstream.status}: ${upstreamText.slice(0, 300)}`);
    }

    let result: Record<string, unknown> | null = null;
    try {
      result = JSON.parse(upstreamText) as Record<string, unknown> | null;
    } catch {
      // A plain-text reply such as "OK" counts as success
    }
    if (result?.status === "error" || result?.ok === false) {
      throw new Error(`Apps Script rejected the RSVP: ${upstreamText.slice(0, 300)}`);
    }

    return Response.json({ ok: true, mode: "remote" });
  } catch (err) {
    console.error("[rsvp] submission failed:", err);
    return reject(SAVE_ERROR, 502);
  }
}
