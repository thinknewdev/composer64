// Talks to server.py (the local helper). Every request carries the random token from the page.
const TOKEN = document.querySelector('meta[name="c64-token"]')?.content || '';
export class ApiError extends Error {
  constructor(status, data) { super(data?.error || ('Request failed (' + status + ')')); this.status = status; this.data = data || {}; }
}
async function call(method, path, body, raw) {
  const opt = { method, headers: { 'X-Token': TOKEN } };
  if (body !== undefined) {
    if (raw) { opt.body = body; opt.headers['Content-Type'] = 'application/octet-stream'; }
    else { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
  }
  let r;
  try { r = await fetch(path, opt); } catch (e) { throw new ApiError(0, { error: 'The Composer 64 helper is not answering. Quit and open the app again.' }); }
  let data = null;
  const text = await r.text();
  try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { error: text.slice(0, 200) }; }
  if (!r.ok) throw new ApiError(r.status, data);
  return data;
}
export const api = {
  get: p => call('GET', p), post: (p, b) => call('POST', p, b), raw: (p, b) => call('POST', p, b, true),
  available: !!TOKEN,
};
