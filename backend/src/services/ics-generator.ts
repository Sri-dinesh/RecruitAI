/**
 * RFC 5545 iCalendar (.ics) generator for RecruitAI interviews.
 *
 * Pure and dependency-free: formats UTC timestamps, escapes TEXT values
 * (backslash, semicolon, comma, newline), and folds lines to <= 75 chars.
 */

export interface InterviewIcsInput {
  readonly uid: string;
  readonly summary: string;
  readonly description: string;
  readonly startAt: Date;
  readonly durationMinutes: number;
  readonly location?: string | null;
  readonly organizerEmail?: string | null;
  readonly organizerName?: string | null;
  readonly attendeeEmail?: string | null;
  readonly attendeeName?: string | null;
  readonly now?: Date;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatIcsUtc(date: Date): string {
  return (
    `${date.getUTCFullYear()}` +
    `${pad2(date.getUTCMonth() + 1)}` +
    `${pad2(date.getUTCDate())}T` +
    `${pad2(date.getUTCHours())}` +
    `${pad2(date.getUTCMinutes())}` +
    `${pad2(date.getUTCSeconds())}Z`
  );
}

export function escapeIcsText(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,')
    .replaceAll('\r\n', '\\n')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\n');
}

function sanitizeParam(value: string): string {
  return value.replaceAll('"', '').replaceAll('\r', '').replaceAll('\n', '').trim();
}

export function foldIcsLine(line: string): string {
  if (line.length <= 75) {
    return line;
  }
  const chunks: string[] = [line.slice(0, 75)];
  let offset = 75;
  while (offset < line.length) {
    chunks.push(` ${line.slice(offset, offset + 74)}`);
    offset += 74;
  }
  return chunks.join('\r\n');
}

export function buildInterviewIcs(input: InterviewIcsInput): string {
  const created = input.now ?? new Date();
  const start = input.startAt;
  const end = new Date(start.getTime() + Math.max(15, input.durationMinutes) * 60_000);

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//RecruitAI//Interview Scheduler//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    `UID:${sanitizeParam(input.uid)}@recruitai.app`,
    `DTSTAMP:${formatIcsUtc(created)}`,
    `DTSTART:${formatIcsUtc(start)}`,
    `DTEND:${formatIcsUtc(end)}`,
    `SUMMARY:${escapeIcsText(input.summary)}`,
    `DESCRIPTION:${escapeIcsText(input.description)}`,
  ];

  if (input.location && input.location.trim()) {
    lines.push(`LOCATION:${escapeIcsText(input.location.trim())}`);
    if (/^https?:\/\//i.test(input.location.trim())) {
      lines.push(`URL:${input.location.trim()}`);
    }
  }

  if (input.organizerEmail && input.organizerEmail.trim()) {
    const cn = input.organizerName ? `;CN="${sanitizeParam(input.organizerName)}"` : '';
    lines.push(`ORGANIZER${cn}:mailto:${sanitizeParam(input.organizerEmail)}`);
  }

  if (input.attendeeEmail && input.attendeeEmail.trim()) {
    const cn = input.attendeeName ? `;CN="${sanitizeParam(input.attendeeName)}"` : '';
    lines.push(
      `ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE${cn}:mailto:${sanitizeParam(input.attendeeEmail)}`,
    );
  }

  lines.push('STATUS:CONFIRMED', 'SEQUENCE:0', 'END:VEVENT', 'END:VCALENDAR');

  return `${lines.map(foldIcsLine).join('\r\n')}\r\n`;
}
