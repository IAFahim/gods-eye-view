/**
 * Getting a list out: CSV (opens in Excel), JSON, and plain text to paste.
 */

/** A CSV cell. Quotes as RFC 4180 does, and defuses spreadsheet formulas. */
function cell(value) {
  let text = value == null ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * @param {object} list A board list item.
 * @param {Array<{county: object, member: object}>} rows Counties in the list, sorted.
 */
export function listCsv(list, rows) {
  const header = ['list', 'state', 'state_code', 'county', 'county_full', 'fips', 'added_by', 'added_at'];
  const lines = rows.map(({ county, member }) =>
    [
      list.data.name,
      county.state,
      county.st,
      county.name,
      county.full,
      county.geoid,
      member?.addedBy ?? '',
      member?.addedAt ? new Date(member.addedAt).toISOString() : '',
    ]
      .map(cell)
      .join(','),
  );
  // The byte-order mark makes Excel read the file as UTF-8.
  return `﻿${[header.join(','), ...lines].join('\r\n')}\r\n`;
}

export function listJson(list, rows) {
  return `${JSON.stringify(
    {
      list: list.data.name,
      color: list.data.color,
      note: list.data.note || undefined,
      exportedAt: new Date().toISOString(),
      count: rows.length,
      counties: rows.map(({ county, member }) => ({
        fips: county.geoid,
        county: county.full,
        state: county.state,
        st: county.st,
        addedBy: member?.addedBy,
        addedAt: member?.addedAt ? new Date(member.addedAt).toISOString() : undefined,
      })),
    },
    null,
    2,
  )}\n`;
}

/** "Travis County, TX", one per line. */
export function listText(rows) {
  return rows.map(({ county }) => `${county.full}, ${county.st}`).join('\n');
}

export function fileName(name, ext) {
  const slug =
    String(name || 'list')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'list';
  return `${slug}-${new Date().toISOString().slice(0, 10)}.${ext}`;
}

export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Copy text. The async clipboard needs https; plain http on the LAN uses the old way. */
export async function copyText(text) {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the selection copy.
    }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}
