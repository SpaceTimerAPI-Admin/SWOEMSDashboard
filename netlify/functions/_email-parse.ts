/**
 * Pull the ORIGINAL sender out of a forwarded email (Outlook, Gmail, Apple Mail),
 * plus the original subject, date and body. If the email wasn't a forward, the
 * person who sent it is treated as the requester.
 */

export type Parsed = {
  forwarded: boolean;
  requesterName: string | null;
  requesterEmail: string | null;
  subject: string;
  sent: string | null;
  body: string;
  forwarderNote: string;
};

const EMAIL_RE = /[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

const MARKERS: RegExp[] = [
  /^[ \t>]*-{2,}\s*Forwarded message\s*-{2,}[ \t]*$/im,   // Gmail
  /^[ \t>]*Begin forwarded message:?[ \t]*$/im,            // Apple Mail
  /^[ \t>]*-{3,}\s*Original Message\s*-{3,}[ \t]*$/im,     // Outlook (older)
  /^[ \t>]*_{10,}[ \t]*$/m,                                // Outlook separator line
];

export function htmlToText(html: string): string {
  return String(html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d|table)>/gi, "\n")
    .replace(/<hr[^>]*>/gi, "\n__________\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
}

export function cleanSubject(s: string): string {
  let out = String(s || "").trim();
  for (let i = 0; i < 5; i++) {
    const next = out.replace(/^\s*(fwd?|fw|re|aw|tr)\s*:\s*/i, "").replace(/^\s*\[(fwd?|fw)\]\s*/i, "");
    if (next === out) break;
    out = next;
  }
  return out.trim() || "(no subject)";
}

/** "John Doe <john@x.com>", "Doe, John [mailto:john@x.com]", "john@x.com" → name + email */
export function parseAddress(raw: string): { name: string | null; email: string | null } {
  const s = String(raw || "").replace(/\*/g, "").trim();
  const m = s.match(/mailto:([^\]\s>]+)/i) || s.match(/<\s*([^>\s]+@[^>\s]+)\s*>/) || s.match(EMAIL_RE);
  const email = m ? String(m[1] || m[0]).trim().replace(/[.,;]+$/, "") : null;
  let name = s
    .replace(/\[mailto:[^\]]*\]/i, "")
    .replace(/<[^>]*>/, "")
    .replace(EMAIL_RE, "")
    .replace(/["'()]/g, "")
    .trim();
  if (!name) name = null as any;
  return { name: name || null, email: email && EMAIL_RE.test(email) ? email.toLowerCase() : null };
}

export function parseForwarded(input: {
  text?: string | null; html?: string | null; subject?: string | null;
  fromEmail: string; fromName?: string | null;
}): Parsed {
  let text = String(input.text || "").replace(/\r\n?/g, "\n");
  if (!text.trim() && input.html) text = htmlToText(input.html);

  // Earliest forward marker, else the first "From:" line that isn't the very first line.
  let idx = -1;
  for (const re of MARKERS) {
    const m = re.exec(text);
    if (m && (idx < 0 || m.index < idx)) idx = m.index;
  }
  const fromLine = /^[ \t>*]*From:[* \t]/im.exec(text);
  if (idx < 0 && fromLine && fromLine.index > 0) idx = fromLine.index;
  if (idx < 0 && fromLine && fromLine.index === 0) idx = 0;

  if (idx >= 0) {
    const forwarderNote = text.slice(0, idx).trim();
    const rest = text.slice(idx).split("\n");

    // Read the header block: lines until the first blank line after a From: line.
    const hdr: Record<string, string> = {};
    let i = 0, sawFrom = false, last = "";
    for (; i < Math.min(rest.length, 40); i++) {
      const line = rest[i].replace(/^[ \t>]*/, "");
      const h = line.match(/^\*?(From|Sent|Date|To|Cc|Subject)\*?:\*?\s*(.*)$/i);
      if (h) {
        const key = h[1].toLowerCase();
        if (key === "from") sawFrom = true;
        if (!(key in hdr)) hdr[key] = h[2].trim();
        last = key;
        continue;
      }
      if (!sawFrom) continue; // marker line / anything before the From: line
      if (line.trim() === "") { i++; break; }
      // A long To:/Cc: list wrapped onto the next line — still part of the headers.
      if ((last === "to" || last === "cc") && /@|;/.test(line)) continue;
      break; // first body line
    }

    if (sawFrom) {
      const addr = parseAddress(hdr.from || "");
      let email = addr.email;
      // Outlook sometimes shows "From: Doe, John" with the address only as a link in the HTML.
      if (!email && input.html && addr.name) {
        const esc = addr.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const hm = new RegExp(`mailto:([^"'>\\s]+)[^>]*>\\s*${esc}`, "i").exec(input.html)
          || new RegExp(`${esc}[^<]{0,40}<a[^>]+mailto:([^"'>\\s]+)`, "i").exec(input.html);
        if (hm && EMAIL_RE.test(hm[1])) email = hm[1].toLowerCase();
      }
      const body = rest.slice(i).join("\n").trim();
      return {
        forwarded: true,
        requesterName: addr.name,
        requesterEmail: email,
        subject: cleanSubject(hdr.subject || input.subject || ""),
        sent: hdr.sent || hdr.date || null,
        body: body || text.trim(),
        forwarderNote,
      };
    }
  }

  // Not a forward — whoever sent it is the requester.
  return {
    forwarded: false,
    requesterName: input.fromName || null,
    requesterEmail: input.fromEmail ? input.fromEmail.toLowerCase() : null,
    subject: cleanSubject(input.subject || ""),
    sent: null,
    body: text.trim(),
    forwarderNote: "",
  };
}

/** The new part of a reply: everything above the quoted earlier messages. */
export function stripQuoted(text: string): string {
  const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
  const stops = [
    /^On .{4,200}wrote:\s*$/i,                         // Gmail / Apple: "On Fri, Dec 4 … wrote:"
    /^-{2,}\s*(Original Message|Forwarded message)/i,
    /^_{10,}\s*$/,                                     // Outlook separator
    /^\*?From:\*?\s.+/i,                               // Outlook header block
    /^Sent from my (iPhone|iPad|Android|mobile)/i,
  ];
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Gmail sometimes wraps "On … wrote:" across two lines.
    if (/^On .{4,200}$/i.test(line.trim()) && /wrote:\s*$/i.test((lines[i + 1] || "").trim())) break;
    if (stops.some(re => re.test(line.trim()))) break;
    if (/^\s*>/.test(line)) continue; // quoted lines
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Out-of-office and other automatic replies shouldn't be added to tickets. */
export function isAutoReply(subject: string, headers: Record<string, any> = {}): boolean {
  const h: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers || {})) h[k.toLowerCase()] = String(v ?? "").toLowerCase();
  if (h["auto-submitted"] && h["auto-submitted"] !== "no") return true;
  if (h["x-autoreply"] || h["x-autorespond"] || h["x-auto-response-suppress"]?.includes("all")) return true;
  if (/^(bulk|junk|auto_reply|list)$/.test(h["precedence"] || "")) return true;
  return /^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|autoreply|undeliverable|delivery status notification)/i.test(String(subject || "").trim());
}

/** Drops Outlook's inline-image placeholders ("[cid:…]", "[Logo… Description automatically generated]"). */
export function stripInlineImages(text: string): string {
  return String(text || "")
    .replace(/\[cid:[^\]]*\]/gi, "")
    .split("\n")
    .filter(line => !/^\s*\[[^\]]*description automatically generated[^\]]*\]\s*$/i.test(line))
    .map(line => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * What the forwarder actually typed above a forward, without their email signature.
 * Cuts at a "-- " signature line or at the first line that is just the forwarder's name
 * ("Anthony McHugh" or "McHugh, Anthony"), so a forward with no note comes back empty.
 */
export function cleanForwarderNote(note: string, names: (string | null | undefined)[]): string {
  const variants = new Set<string>();
  for (const raw of names) {
    const n = String(raw || "").trim().toLowerCase();
    if (!n) continue;
    variants.add(n);
    const m = n.match(/^([^,]+),\s*(.+)$/); // "doe, jane" -> "jane doe"
    if (m) variants.add(`${m[2].trim()} ${m[1].trim()}`);
  }
  const lines = stripInlineImages(note).split("\n");
  const cut = lines.findIndex(l => {
    const t = l.trim().toLowerCase();
    return t === "--" || t === "-- " || variants.has(t);
  });
  return (cut >= 0 ? lines.slice(0, cut) : lines).join("\n").trim();
}
