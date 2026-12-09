/* Shared by the map asset browser and asset pages. Uses the app's sign-in
   (the token the main app keeps in this browser). */
const mk = {
  $: id => document.getElementById(id),

  token() {
    try { return localStorage.getItem('kfm_token'); } catch { return null; }
  },

  esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },

  /** GET a market endpoint; throws an Error whose message is fit to show. */
  async get(path) {
    const token = mk.token();
    if (!token) throw new Error('signin');
    const r = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
    if (r.status === 401) throw new Error('signin');
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
    return body;
  },

  /** Show an error box; a missing or expired sign-in gets a link back to the app. */
  showError(box, err) {
    box.innerHTML = err.message === 'signin'
      ? 'Sign in on the <a href="/" style="color:inherit;text-decoration:underline">main app</a> first, then reload this page.'
      : mk.esc(err.message);
    box.classList.remove('hidden');
  },

  /** UPX with sensible precision: 2 decimals under 100, whole numbers above. */
  price(n) {
    if (n == null) return '<span class="muted">-</span>';
    const digits = Math.abs(n) < 100 ? 2 : 0;
    return `${Number(n).toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: digits })} UPX`;
  },

  int(n) {
    return n == null ? '<span class="muted">-</span>' : Number(n).toLocaleString();
  },

  ago(iso) {
    if (!iso) return '<span class="muted">-</span>';
    const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
    if (mins < 60) return `${Math.max(mins, 1)} min ago`;
    const hours = Math.round(mins / 60);
    if (hours < 48) return `${hours} h ago`;
    return `${Math.round(hours / 24)} days ago`;
  },

  when(iso) {
    return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '-';
  },

  day(iso) {
    return iso ? new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '-';
  },

  /** One line on how fresh the data is. */
  freshness(d) {
    const parts = [];
    if (d.escrowAsOf) parts.push(`For sale as of ${mk.when(d.escrowAsOf)}`);
    if (d.salesFrom) parts.push(`sales history since ${mk.day(d.salesFrom)}`);
    if (d.refreshedAt) parts.push(`summary updated ${mk.ago(d.refreshedAt)}`);
    return parts.join(' · ');
  },

  assetUrl(a) {
    return `/asset.html?c=${encodeURIComponent(a.category)}&t=${encodeURIComponent(a.token_name)}`;
  },

  /** Save `content` as a file via a throwaway link; works without a server round-trip. */
  downloadBlob(filename, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  /** RFC 4180: quote a cell that holds a comma, quote or newline; double any quotes inside. */
  toCSV(headers, rows) {
    const cell = v => {
      const s = v == null ? '' : String(v);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [headers, ...rows].map(r => r.map(cell).join(',')).join('\r\n');
  },

  /** `headers`: string[]. `rows`: one array of cells per row, same order as headers. */
  exportCSV(filename, headers, rows) {
    // A leading BOM so Excel reads the UTF-8 (player account ids, etc.) correctly.
    mk.downloadBlob(`${filename}.csv`, `\uFEFF${mk.toCSV(headers, rows)}`, 'text/csv;charset=utf-8');
  },

  /** Needs SheetJS (`XLSX`) loaded on the page; silently does nothing without it. */
  exportXLSX(filename, sheetName, headers, rows) {
    if (typeof XLSX === 'undefined') return;
    const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, sheetName.slice(0, 31)); // Excel's sheet-name limit
    XLSX.writeFile(book, `${filename}.xlsx`);
  },
};
