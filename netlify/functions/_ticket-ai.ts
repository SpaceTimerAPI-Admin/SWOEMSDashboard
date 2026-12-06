/**
 * Uses Claude (the same API key Elijah uses) to fill in a work order from an email:
 * a short title, the park location, the category, and how urgent it is.
 * If the AI is unavailable or slow, sensible defaults are used — a ticket is always created.
 */

export const TAGS = ["Lighting", "Sound", "Video", "Rides", "Misc"] as const;
export type Tag = (typeof TAGS)[number];

export type TicketFields = {
  title: string;
  location: string;
  tag: Tag;
  urgent: boolean;
  reason: string;     // one line on why — shown to staff in an internal note
  ai: boolean;        // false = defaults were used
};

const MODEL = process.env.TICKET_AI_MODEL || "claude-sonnet-4-6";

/** The most-used locations on recent tickets, so the AI reuses the team's own names for places. */
export async function knownLocations(supabase: any, limit = 60): Promise<string[]> {
  try {
    const { data } = await supabase
      .from("tickets").select("location")
      .order("created_at", { ascending: false })
      .limit(600);
    const counts = new Map<string, number>();
    for (const r of data || []) {
      const loc = String(r.location || "").trim();
      if (!loc || /^email request$/i.test(loc) || loc.length > 60) continue;
      counts.set(loc, (counts.get(loc) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([l]) => l);
  } catch {
    return [];
  }
}

export async function classifyEmail(input: {
  subject: string; body: string; forwarderNote?: string; locations: string[];
}): Promise<TicketFields> {
  const fallback: TicketFields = {
    title: input.subject.slice(0, 140), location: "Email request", tag: "Misc", urgent: false,
    reason: "AI unavailable — defaults used", ai: false,
  };
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return fallback;

  const system = `You file maintenance work orders for SeaWorld Orlando's Entertainment Maintenance team (show lighting, sound, video, rides and show equipment).
Read the email and fill in the work order. Rules:
- title: a short, specific summary of the problem (max 80 characters), e.g. "Left main speaker crackling — Bayside Stadium". No "FW:", ticket numbers or greetings.
- location: where in the park the problem is. If it matches one of the KNOWN LOCATIONS (even loosely, e.g. "Bayside" → "Bayside Stadium"), use that exact spelling. If the email names a place not on the list, use the place as written. If no location is given at all, use "Unknown — see details".
- tag: Lighting (fixtures, dimmers, DMX, lighting consoles), Sound (speakers, amps, mics, Q-SYS, BGM, paging), Video (screens, projectors, LED walls, cameras, video playback), Rides (ride systems and ride show elements), Misc (anything else or unclear).
- urgent: true only if it affects a show, guests or safety today, or the sender says it's urgent / ASAP / before tonight. Otherwise false.
- reason: one short sentence explaining your choices.`;

  const user = `KNOWN LOCATIONS:\n${input.locations.length ? input.locations.map(l => `- ${l}`).join("\n") : "(none yet)"}\n\nEMAIL SUBJECT: ${input.subject}\n${input.forwarderNote ? `\nNOTE FROM THE PERSON WHO FORWARDED IT: ${input.forwarderNote.slice(0, 1000)}\n` : ""}\nEMAIL BODY:\n${input.body.slice(0, 6000)}`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 12_000);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 400,
        system,
        messages: [{ role: "user", content: user }],
        tools: [{
          name: "file_work_order",
          description: "File the work order fields.",
          input_schema: {
            type: "object",
            properties: {
              title: { type: "string" },
              location: { type: "string" },
              tag: { type: "string", enum: [...TAGS] },
              urgent: { type: "boolean" },
              reason: { type: "string" },
            },
            required: ["title", "location", "tag", "urgent", "reason"],
          },
        }],
        tool_choice: { type: "tool", name: "file_work_order" },
      }),
    });
    if (!res.ok) { console.error("[ticket-ai] API error:", res.status, (await res.text()).slice(0, 200)); return fallback; }
    const data: any = await res.json();
    const out = (data?.content || []).find((c: any) => c.type === "tool_use")?.input;
    if (!out) return fallback;

    const tag = (TAGS as readonly string[]).includes(out.tag) ? (out.tag as Tag) : "Misc";
    const title = String(out.title || "").replace(/\s+/g, " ").trim().slice(0, 140) || fallback.title;
    const location = String(out.location || "").replace(/\s+/g, " ").trim().slice(0, 80) || fallback.location;
    return { title, location, tag, urgent: out.urgent === true, reason: String(out.reason || "").slice(0, 300), ai: true };
  } catch (e: any) {
    console.error("[ticket-ai] failed:", e?.name === "AbortError" ? "timed out" : e?.message);
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}
