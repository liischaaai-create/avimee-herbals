const fetch = require('node-fetch');

class UserError extends Error {}

function apiKey() {
  const k = process.env.GOOGLE_MAPS_API_KEY;
  if (!k || k.startsWith('your-')) throw new UserError('GOOGLE_MAPS_API_KEY is not set in .env');
  return k;
}

async function getJson(url, opts = {}) {
  const r = await fetch(url, { timeout: 10000, ...opts });
  return r.json();
}

// ── Text helpers ─────────────────────────────────────────────────────────────

const ALIASES = {
  bangalore: 'bengaluru', bombay: 'mumbai', madras: 'chennai', calcutta: 'kolkata',
  gurgaon: 'gurugram', poona: 'pune', baroda: 'vadodara', trivandrum: 'thiruvananthapuram',
  mysore: 'mysuru', orissa: 'odisha', pondicherry: 'puducherry',
};
const norm = s => { const n = String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); return ALIASES[n] || n; };
const looselyEqual = (a, b) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || x.includes(y) || y.includes(x)); };
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function similarity(a, b) {
  a = String(a).toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  b = String(b).toLowerCase().replace(/[^a-z0-9 ]/g, '').trim();
  if (!a || !b) return 0;
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]; dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return 1 - dp[b.length] / Math.max(a.length, b.length);
}

// Finds the run of words in `text` that best matches `target` (same word count ±1).
function findFuzzy(text, target) {
  const words = [...text.matchAll(/[^\s,]+/g)];
  const n = target.trim().split(/\s+/).length;
  let best = null;
  for (let size = Math.max(1, n - 1); size <= n + 1; size++) {
    for (let i = 0; i + size <= words.length; i++) {
      const start = words[i].index;
      const end = words[i + size - 1].index + words[i + size - 1][0].length;
      const piece = text.slice(start, end);
      const score = similarity(piece, target);
      if (!best || score > best.score) best = { start, end, text: piece, score };
    }
  }
  return best;
}

// Numbers that belong to a sector/road/tower etc. are not house numbers.
const NUMBERED_PLACE_RE = /\b(sector|sec|phase|block|road|rd|street|st|lane|gali|pocket|tower|wing|floor|stage|cross|main)\s*[-:#.]?\s*\d+[a-z]?\b/gi;
const HOUSE_RE = /\b(?:flat|house|plot|door|room|shop|bungalow|villa|h)\.?\s*(?:no\.?)?\s*[-:#.]?\s*[a-z]?-?\d+[a-z]?\b|#\s*\d+[a-z]?|(?:^|[\s,])[a-z]{0,2}[- ]?\d{1,5}[a-z]?(?=[\s,]|$)/i;
// Also matches joined names like "Rajivnagar" or "Rampura".
const STREET_RE = /\b(sector|sec|pocket|block|phase|gali|lane|road|rd|street|marg|path|nagar|colony|layout|cross|main|chowk|wadi|pada|vihar|enclave)\b|\w(nagar|colony|wadi|wada|pada|pura|puram|abad|ganj|vihar|palli)\b/i;
const BUILDING_RE = /\b(society|soc|socity|soceity|sociaty|societi|apartments?|apts?|appartments?|heights|towers?|residency|residence|complex|enclave|villas?|bungalows?|plaza|mansion|chawl|niwas|nivas|bhavan|bhawan|sadan|kunj|gardens?|homes|building|bldg|flats|shrushti|srushti|sankul|darshan|dham|arcade|park|nest)\b/i;
const FLOOR_WORDS_RE = /\b(ground|first|second|third|fourth|fifth|\d+(st|nd|rd|th)|upper|lower|top)?\s*(floor|flr)\b|\bmezz?an+ine\b|\bbasement\b|\b(office|shop|flat|unit)\s*(no\.?)?\b/gi;
const LANDMARK_RE = /\b(near|nr\.?|opp\.?|opposite|behind|beside|next to|in front of)\b/i;

// ── External lookups (read-only) ─────────────────────────────────────────────

async function validateAddress(lines, city, state, pin) {
  const body = { address: { regionCode: 'IN', addressLines: lines,
    ...(city && { locality: city }), ...(state && { administrativeArea: state }), ...(pin && { postalCode: pin }) } };
  const d = await getJson(`https://addressvalidation.googleapis.com/v1:validateAddress?key=${apiKey()}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (d.error) throw new Error(`Google Address Validation: ${d.error.message}`);
  const res = d.result;
  return {
    granularity: res.verdict.validationGranularity,
    nextAction: res.verdict.possibleNextAction,
    components: (res.address.addressComponents || []).map(c => ({
      type: c.componentType, text: c.componentName?.text || '', level: c.confirmationLevel,
      inferred: !!c.inferred, spellCorrected: !!c.spellCorrected,
    })),
    raw: res,
  };
}

// With `pin`, Google only searches inside that PIN area.
async function geocodeText(q, pin) {
  const components = encodeURIComponent(`country:IN${pin ? `|postal_code:${pin}` : ''}`);
  const d = await getJson(`https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(q)}&region=in&components=${components}&key=${apiKey()}`);
  if (d.status !== 'OK') return { error: d.error_message || d.status };
  const top = d.results[0];
  return {
    formatted: top.formatted_address, partial: !!top.partial_match, location: top.geometry.location, types: top.types,
    comps: top.address_components.filter(c => c.long_name !== 'Unnamed Road').map(c => ({ name: c.long_name, types: c.types })),
    raw: top,
  };
}

async function pinAt({ lat, lng }) {
  const d = await getJson(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&region=in&result_type=postal_code&key=${apiKey()}`);
  return d.results?.[0]?.address_components.find(c => c.types.includes('postal_code'))?.long_name || '';
}

function distanceKm(a, b) {
  const rad = x => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

// Places Text Search knows many buildings and societies that Geocoding misses.
async function findPlaceByName(query, centre, maxKm) {
  const r = await fetch('https://places.googleapis.com/v1/places:searchText', {
    method: 'POST', timeout: 10000,
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey(),
      'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.location,places.types,places.addressComponents' },
    body: JSON.stringify({ textQuery: query, regionCode: 'IN', maxResultCount: 5,
      locationBias: { circle: { center: { latitude: centre.lat, longitude: centre.lng }, radius: maxKm * 1000 } } }),
  });
  const d = await r.json();
  if (d.error) return [];
  return (d.places || []).map(p => ({
    name: p.displayName?.text || '', formatted: p.formattedAddress || '', types: p.types || [],
    location: { lat: p.location.latitude, lng: p.location.longitude },
    comps: (p.addressComponents || []).filter(c => c.longText !== 'Unnamed Road').map(c => ({ name: c.longText, types: c.types })),
  })).filter(p => p.name && distanceKm(centre, p.location) <= maxKm);
}

const LANDMARK_TYPES = [
  'hindu_temple', 'church', 'mosque', 'school', 'secondary_school', 'university', 'hospital', 'shopping_mall',
  'bank', 'post_office', 'police', 'park', 'gas_station', 'bus_station', 'train_station',
  'subway_station', 'movie_theater', 'stadium', 'city_hall', 'library',
];
// Places with many Google reviews are ones locals (and delivery staff) actually know.
const WELL_KNOWN = 50;
const SOMEWHAT_KNOWN = 10;

// Places API (New) Nearby Search: well-known places a delivery person can ask for.
async function nearbyLandmarks(point, radius) {
  const r = await fetch('https://places.googleapis.com/v1/places:searchNearby', {
    method: 'POST', timeout: 10000,
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey(),
      'X-Goog-FieldMask': 'places.displayName,places.primaryTypeDisplayName,places.location,places.userRatingCount' },
    // Primary type only: a consultancy that is merely tagged "bank" is no landmark.
    body: JSON.stringify({ includedPrimaryTypes: LANDMARK_TYPES, maxResultCount: 20, rankPreference: 'POPULARITY',
      locationRestriction: { circle: { center: { latitude: point.lat, longitude: point.lng }, radius } } }),
  });
  const d = await r.json();
  if (d.error) {
    return { error: d.error.status === 'PERMISSION_DENIED'
      ? 'Landmarks are off: turn on "Places API (New)" for this Google key.'
      : `Landmark search failed: ${d.error.message}` };
  }
  const all = (d.places || []).map(p => ({
    name: p.displayName?.text || '', type: p.primaryTypeDisplayName?.text || '', reviews: p.userRatingCount || 0,
    metres: Math.round(distanceKm(point, { lat: p.location.latitude, lng: p.location.longitude }) * 1000),
  })).filter(p => p.name);
  // Nearest well-known places first, then somewhat known, then anything else.
  const tier = p => (p.reviews >= WELL_KNOWN ? 0 : p.reviews >= SOMEWHAT_KNOWN ? 1 : 2);
  all.sort((a, b) => tier(a) - tier(b) || a.metres - b.metres);
  return { list: all.slice(0, 5) };
}

// "Adajan Dn", "Ramnagar (Surat)", "Katargam S.O" → the area name people actually write.
const cleanOffice = name => name.replace(/\([^)]*\)/g, ' ').replace(/\b(dn|nd|s\.?\s?o|b\.?\s?o|h\.?\s?o)\.?\s*$/i, '').replace(/\s+/g, ' ').trim();

const pinCache = new Map();
// India Post public PIN directory: confirms the PIN exists and which district/state it belongs to.
async function indiaPost(pin) {
  if (pinCache.has(pin)) return pinCache.get(pin);
  let out;
  try {
    const d = await getJson(`https://api.postalpincode.in/pincode/${pin}`);
    const po = d[0]?.PostOffice;
    out = po?.length
      ? { valid: true, district: po[0].District, state: po[0].State, offices: [...new Set(po.map(p => cleanOffice(p.Name)))] }
      : { valid: false };
  } catch {
    return { valid: null };
  }
  pinCache.set(pin, out);
  return out;
}

// ── Typed address check ──────────────────────────────────────────────────────

const BROAD_TYPES = ['locality', 'administrative_area_level_1', 'administrative_area_level_2', 'administrative_area_level_3', 'administrative_area_level_4', 'country', 'postal_code'];

// Does a geocoding result name a place the customer actually typed (beyond city/state/PIN)?
function matchesTyped(g, text) {
  // House numbers like "12" match almost anything, so only names with letters count.
  const names = [g.formatted.split(',')[0].trim(), ...g.comps.filter(c => !c.types.some(t => BROAD_TYPES.includes(t))).map(c => c.name)]
    .filter(n => /[a-z]{3,}/i.test(n));
  const typed = text.split(',').map(s => s.trim()).filter(Boolean);
  return names.some(n => norm(text).includes(norm(n)) || typed.some(s => similarity(s, n) >= 0.8));
}

function cleanInput({ lines, city = '', state = '', pin = '' }) {
  lines = lines.map(l => l.trim().replace(/(\s*,)+\s*$/, '').replace(/,(\s*,)+/g, ',')).filter(Boolean);
  const text = lines.join(', ');
  pin = pin.replace(/\s/g, '') || text.match(/\b[1-9]\d{5}\b/)?.[0] || '';
  return { lines, text, city: city.trim(), state: state.trim(), pin };
}

// Category 1: a free check (no Google key) — everything present and the area matches India Post's list for the PIN.
async function quickCheck(input) {
  const { text, city, state, pin } = cleanInput(input);
  const segs = text.split(',').map(s => s.trim()).filter(Boolean);
  const house = text.replace(NUMBERED_PLACE_RE, ' ').match(HOUSE_RE)?.[0].replace(/^[\s,]+/, '').trim();
  const building = segs.find(s => (BUILDING_RE.test(s) || STREET_RE.test(s)) && !LANDMARK_RE.test(s));
  const ip = /^[1-9]\d{5}$/.test(pin) ? await indiaPost(pin) : { valid: false };
  const area = ip.valid ? ip.offices.find(o => norm(text).includes(norm(o))) : '';
  const cityOk = ip.valid && (city ? looselyEqual(city, ip.district) : norm(text).includes(norm(ip.district)));
  const stateOk = ip.valid && (!state || looselyEqual(state, ip.state) || similarity(state, ip.state) >= 0.8);
  if (!(house && building && area && cityOk && stateOk)) return null;

  const finalState = state || ip.state;
  const parts = [text];
  [city || ip.district, finalState].forEach(v => { if (v && !norm(parts.join(' ')).includes(norm(v))) parts.push(v); });
  const typedLandmark = segs.find(s => LANDMARK_RE.test(s));
  return {
    category: 1, verdict: 'READY', title: 'Ready to ship',
    message: 'This address has everything a courier needs, and the area matches the PIN code in India Post records. No Google check was needed.',
    confidence: 'High', confidenceWhy: 'Checked against India Post records (free). Google was not used, so there was no cost.',
    correctedAddress: `${parts.join(', ')} - ${pin}`,
    changes: state ? [] : [`State added from PIN: ${ip.state}`],
    checklist: [
      { label: 'Flat / house number', required: true, typed: house, status: 'ok', value: house, note: '' },
      { label: 'Building / society / street', required: true, typed: building, status: 'ok', value: building, note: '' },
      { label: 'Area / locality', required: true, typed: area, status: 'ok', value: area, note: `India Post lists ${area} under PIN ${pin}.` },
      { label: 'Landmark', required: false, typed: typedLandmark || '', status: typedLandmark ? 'ok' : 'optional', value: typedLandmark || '', note: typedLandmark ? '' : 'Not needed — the address is complete.' },
      { label: 'City', required: true, typed: city, status: city ? 'ok' : 'fixed', value: city || ip.district, note: '' },
      { label: 'State', required: true, typed: state, status: state ? 'ok' : 'fixed', value: finalState, note: '' },
      { label: 'PIN code', required: true, typed: pin, status: 'ok', value: pin, note: `India Post confirms: ${ip.district} district.` },
    ],
    landmarks: null, map: null, technical: { indiaPost: ip },
  };
}

function buildWhatsAppMessage({ order, missing, pinProblem, pin, landmark }) {
  const need = missing.map(m => m.toLowerCase());
  const lines = [
    `Hello! This is Avimee Herbals about your order${order ? ` ${order}` : ''}.`,
    '',
    need.length
      ? `We want to deliver your parcel without delay, but your address is missing: ${need.join(', ')}.`
      : 'We want to deliver your parcel without delay, but we could not confirm your address.',
    '',
    'Please reply here with:',
    '1. Your current location: tap Attach (paperclip) → Location → "Send your current location"',
    '2. Your house / flat number and building name',
  ];
  if (pinProblem) lines.push(`3. Please also confirm your PIN code (we have ${pin})`);
  if (landmark) lines.push('', `Is your home near ${landmark}?`);
  lines.push('', 'Thank you!');
  return lines.join('\n');
}

const CATEGORY_TEXT = {
  1: 'Category 1 · Deliverable as typed',
  2: 'Category 2 · Fixed by our system',
  3: 'Category 3 · Ask the customer on WhatsApp',
};

// Sorts an address into the 3 categories: free check first, Google only if needed, WhatsApp last.
async function triage(input, { order = '' } = {}) {
  const quick = await quickCheck(input);
  if (quick) return { ...quick, categoryText: CATEGORY_TEXT[1] };

  const r = await checkAddress(input);
  // Category 2 is only for incomplete addresses. A complete address with a spelling slip still delivers,
  // so it stays in Category 1, ships as typed, and spelling fixes are shown only as suggestions.
  const filledIn = r.checklist.filter(x => x.required && x.status === 'fixed' && !x.typed);
  if (r.verdict === 'READY' || (r.verdict === 'FIXED' && !filledIn.length)) {
    const { text, city, state, pin } = cleanInput(input);
    const parts = [text];
    [city, state].forEach(v => { if (v && !norm(parts.join(' ')).includes(norm(v))) parts.push(v); });
    return {
      ...r, category: 1, categoryText: CATEGORY_TEXT[1], verdict: 'READY', title: 'Ready to ship',
      message: 'This address already has everything a courier needs (confirmed with Google). Ship it exactly as the customer typed it.',
      correctedAddress: parts.join(', ') + (pin && !text.includes(pin) ? ` - ${pin}` : ''),
      changes: [], suggestions: r.changes,
    };
  }
  if (r.verdict === 'FIXED') return { ...r, category: 2, categoryText: CATEGORY_TEXT[2] };

  const missing = r.checklist.filter(x => x.required && x.status === 'missing').map(x => x.label);
  const lm = r.checklist.find(x => x.label === 'Landmark');
  const landmark = ['fixed', 'suggested'].includes(lm?.status) ? lm.value.replace(/^Near\s+/i, '').replace(/\?$/, '') : '';
  return {
    ...r, category: 3, categoryText: CATEGORY_TEXT[3],
    whatsappMessage: buildWhatsAppMessage({
      order, missing, landmark, pin: cleanInput(input).pin,
      pinProblem: r.checklist.some(x => x.label === 'PIN code' && x.status === 'problem'),
    }),
    courierNote: 'If the customer does not reply before dispatch: ship with a note asking the courier to call the customer for the house number on the delivery day.',
  };
}

async function checkAddress(input) {
  const { lines, text, city, state, pin } = cleanInput(input);

  const avPromise = validateAddress(lines, city, state, pin);
  const query = [text, city, state].filter(Boolean).join(', ');

  // The customer's PIN comes first: if it is a real PIN, Google may only search inside it.
  const ip = /^[1-9]\d{5}$/.test(pin) ? await indiaPost(pin) : null;
  const pinTrusted = !!ip && ip.valid !== false && !(ip.valid && state && !looselyEqual(ip.state, state) && similarity(ip.state, state) < 0.7);
  let gc, pinCentre = null, outside = null;
  if (pinTrusted) {
    const [inPin, centre] = await Promise.all([geocodeText(query, pin), geocodeText(pin, pin)]);
    pinCentre = centre.error ? null : centre.location;
    // Inside a PIN, Google may return just some area of that PIN; only accept it if it matches what was typed.
    gc = !inPin.error && (!inPin.partial || matchesTyped(inPin, text)) ? inPin : { error: 'NOT_IN_PIN' };
    if (gc.error && pinCentre) {
      // Look the building up by name in Google's business directory, near the customer's PIN.
      // Floor and flat words confuse the search, so also try the bare building name. Results vary, so ask 3 ways.
      const bare = text.replace(FLOOR_WORDS_RE, ' ').replace(NUMBERED_PLACE_RE, ' ').replace(HOUSE_RE, ' ')
        .replace(/\s*,\s*,+/g, ',').replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '');
      const queries = [...new Set([query, `${bare}, ${city || ip.district}`, `${bare} ${pin}`])];
      const found = (await Promise.all(queries.map(q => findPlaceByName(q, pinCentre, 5)))).flat();
      const named = found
        .map(p => ({ p, score: findFuzzy(text, p.name)?.score || 0 }))
        .filter(x => x.score >= 0.8)
        .sort((a, b) => b.score - a.score || distanceKm(pinCentre, a.p.location) - distanceKm(pinCentre, b.p.location))[0]?.p;
      if (named) {
        gc = { formatted: `${named.name}, ${named.formatted}`, partial: true, location: named.location,
          types: named.types, comps: named.comps, raw: named, viaPlaces: true };
      }
    }
    if (gc.error) {
      const free = await geocodeText(`${query}, ${pin}`);
      const freePin = free.comps?.find(c => c.types.includes('postal_code'))?.name;
      const insidePin = !free.error && (
        freePin === pin
        || (pinCentre && distanceKm(free.location, pinCentre) <= 4)
        || (ip.valid && free.comps.some(c => !c.types.some(t => BROAD_TYPES.includes(t)) && ip.offices.some(o => norm(o) === norm(c.name))))
        || (!freePin && await pinAt(free.location) === pin));
      if (insidePin) gc = free;
      else if (!free.error) outside = { pin: freePin, area: free.comps.find(c => c.types.includes('sublocality_level_1'))?.name, formatted: free.formatted };
    }
  } else {
    gc = await geocodeText([query, pin].filter(Boolean).join(', '));
  }
  const av = await avPromise;
  const avComp = type => av.components.find(c => c.type === type);
  const gFindRaw = type => gc.comps?.find(c => c.types.includes(type))?.name;

  // How far can we trust Google's map match?
  let confidence = 'High', confidenceWhy = 'Google found this exact place on the map.';
  const gState = gFindRaw('administrative_area_level_1');
  if (gc.error && outside) {
    confidence = 'Low';
    confidenceWhy = `Google could not find this address inside PIN ${pin}. It only found a similar name in ${outside.area || 'another area'}${outside.pin ? ` (PIN ${outside.pin})` : ''}, which is probably a different place, so it was NOT used.`;
  } else if (gc.error) {
    confidence = 'Low'; confidenceWhy = "Google couldn't find this place on the map, so it could not suggest anything.";
  } else if ((city && !gc.comps.some(c => looselyEqual(c.name, city))) ||
             (state && gState && !looselyEqual(gState, state) && similarity(gState, state) < 0.7)) {
    confidence = 'Low'; confidenceWhy = "Google's best match is in a different city or state, so its suggestions were NOT used.";
  } else if (gc.viaPlaces) {
    confidence = 'Medium'; confidenceWhy = `Google's map search missed this, but its business directory has "${gc.raw.name}" inside PIN ${pin}'s area. Likely right — check on the map.`;
  } else if (gc.partial || !['PREMISE', 'SUB_PREMISE'].includes(av.granularity)) {
    confidence = 'Medium'; confidenceWhy = 'Google matched only part of this address. Its suggestions are a good guess, not a sure thing.';
  }
  const useG = confidence !== 'Low';
  const g = type => (useG ? gFindRaw(type) : undefined);

  const changes = [];
  const items = [];
  const add = (label, required, typed, status, value, note) => items.push({ label, required, typed: typed || '', status, value: value || '', note: note || '' });

  let fixedText = text;
  const replaceFuzzy = (target, minScore) => {
    const m = findFuzzy(fixedText, target);
    if (!m || m.score < minScore || norm(m.text) === norm(target)) return false;
    fixedText = fixedText.slice(0, m.start) + target + fixedText.slice(m.end);
    changes.push(`Spelling fixed: "${m.text}" → "${target}"`);
    return true;
  };

  // Spelling 1: names Address Validation itself corrected (e.g. "Goregon East" → "Goregaon East").
  for (const c of av.components) {
    if (!/premise|point_of_interest|landmark|route|sublocality|neighborhood|establishment/.test(c.type)) continue;
    if (norm(fixedText).includes(norm(c.text))) continue;
    replaceFuzzy(c.text, 0.75);
  }

  // Spelling 2: Address Validation keeps unknown names as typed; Geocoding often knows the right spelling.
  if (useG) {
    const candidates = [...new Set([gc.formatted.split(',')[0].trim(), ...gc.comps.map(c => c.name)])];
    for (const c of av.components) {
      if (c.level === 'CONFIRMED' || !/premise|point_of_interest|landmark|route|sublocality|neighborhood|establishment/.test(c.type)) continue;
      let best = null, score = 0;
      for (const cand of candidates) { const s = similarity(c.text, cand); if (s > score) { best = cand; score = s; } }
      const re = new RegExp(escapeRe(c.text), 'i');
      if (best && score >= 0.7 && norm(best) !== norm(c.text) && re.test(fixedText)) {
        fixedText = fixedText.replace(re, best);
        changes.push(`Spelling fixed: "${c.text}" → "${best}"`);
      }
    }
  }
  const segs = fixedText.split(',').map(s => s.trim()).filter(Boolean);

  // 1. House / flat number
  const houseTyped = text.replace(NUMBERED_PLACE_RE, ' ').match(HOUSE_RE)?.[0].replace(/^[\s,]+/, '').trim();
  if (houseTyped) add('Flat / house number', true, houseTyped, 'ok', houseTyped);
  else add('Flat / house number', true, '', 'missing', '', 'Only the customer knows this. Google can never guess it.');

  // 2. Building / society / street
  const buildingTyped = segs.find(s => (BUILDING_RE.test(s) || STREET_RE.test(s)) && !LANDMARK_RE.test(s))
    || av.components.find(c => c.type === 'premise' && !/\d/.test(c.text))?.text
    || avComp('route')?.text;
  if (buildingTyped) add('Building / society / street', true, buildingTyped, 'ok', buildingTyped);
  else if (g('route')) add('Building / society / street', true, '', 'fixed', g('route'), "Street taken from Google's map match.");
  else add('Building / society / street', true, '', 'missing', '', 'Add the building, society or street name.');

  // 3. Area / locality
  const avArea = av.components.find(c => ['sublocality_level_1', 'sublocality', 'neighborhood'].includes(c.type))?.text;
  const gArea = g('sublocality_level_1');
  const pinOffices = pinTrusted && ip.valid ? ip.offices : [];
  const typedOffice = pinOffices.find(o => norm(fixedText).includes(norm(o)));
  if (avArea) add('Area / locality', true, avArea, 'ok', avArea);
  else if (typedOffice) add('Area / locality', true, typedOffice, 'ok', typedOffice);
  else if (gArea && norm(fixedText).includes(norm(gArea))) add('Area / locality', true, gArea, 'ok', gArea);
  else if (gArea) { add('Area / locality', true, '', 'fixed', gArea, 'Filled in by Google.'); changes.push(`Area added: ${gArea}`); }
  else if (pinOffices.length === 1) {
    add('Area / locality', true, '', 'fixed', pinOffices[0], `From India Post: PIN ${pin} is the ${pinOffices[0]} area.`);
    changes.push(`Area added from PIN ${pin}: ${pinOffices[0]}`);
  } else if (pinOffices.length > 1) {
    add('Area / locality', true, '', 'missing', '', `PIN ${pin} covers: ${pinOffices.slice(0, 6).join(', ')}. Ask the customer which area.`);
  } else add('Area / locality', true, '', 'missing', '', 'Add the area or locality name.');

  // 4. Landmark — the nearest well-known place, searched around the best point we trust.
  const point = useG ? gc.location : pinCentre;
  const basis = !point ? null : useG && (confidence === 'High' || gc.viaPlaces) ? 'building' : useG ? 'area' : 'pin';
  const landmarks = point ? await nearbyLandmarks(point, { building: 500, area: 1000, pin: 1500 }[basis]) : { error: 'No location found to search around.' };
  if (landmarks.list) landmarks.basis = basis;
  const nearest = landmarks.list?.[0];
  const typedLandmark = segs.find(s => LANDMARK_RE.test(s)) || avComp('landmark')?.text;
  if (typedLandmark) {
    add('Landmark', false, typedLandmark, 'ok', typedLandmark);
  } else if (nearest && basis === 'building') {
    add('Landmark', false, '', 'fixed', `Near ${nearest.name}`, `${nearest.type}, about ${nearest.metres} m from this address.`);
    changes.push(`Landmark added: Near ${nearest.name} (${nearest.metres} m away)`);
  } else if (nearest) {
    add('Landmark', false, '', 'suggested', `Near ${nearest.name}?`, basis === 'pin'
      ? `Nearest known place to the middle of PIN ${pin}: ${nearest.name}. Not checked against the customer's house — ask the customer.`
      : `Nearest known place in this area: ${nearest.name}. Google is not sure of the exact building — confirm with the customer.`);
  } else {
    add('Landmark', false, '', 'optional', '', landmarks.error || 'No well-known place found nearby.');
  }

  // 5. City
  const avCity = avComp('locality');
  if (city) {
    if (avCity?.spellCorrected && norm(avCity.text) !== norm(city)) {
      add('City', true, city, 'fixed', avCity.text, 'Spelling corrected.'); changes.push(`City spelling fixed: "${city}" → "${avCity.text}"`);
    } else {
      add('City', true, city, 'ok', city, avCity && avCity.level !== 'CONFIRMED' ? 'Google could not fully confirm this city name.' : '');
    }
  } else {
    // Address Validation often labels a typed area (e.g. "Rander") as the city; the map match knows better.
    const avGuess = avCity && !norm(text).includes(norm(avCity.text)) ? avCity.text : '';
    const c = g('locality') || (pinTrusted && ip.valid ? ip.district : '') || avGuess;
    if (c) { add('City', true, '', 'fixed', c, 'Filled in by Google.'); changes.push(`City added: ${c}`); }
    else add('City', true, '', 'missing', '', 'Add the city.');
  }
  const finalCity = items[items.length - 1].value;

  // 6. State
  const stateVal = avComp('administrative_area_level_1')?.text || g('administrative_area_level_1');
  if (state && stateVal && norm(state) === norm(stateVal)) add('State', true, state, 'ok', stateVal);
  else if (state && stateVal && similarity(state, stateVal) >= 0.7) {
    add('State', true, state, 'fixed', stateVal, 'Spelling corrected.'); changes.push(`State spelling fixed: "${state}" → "${stateVal}"`);
  } else if (state && stateVal) add('State', true, state, 'problem', stateVal, `Customer wrote "${state}", but this address is in ${stateVal}.`);
  else if (state) add('State', true, state, 'ok', state);
  else if (stateVal) { add('State', true, '', 'fixed', stateVal, 'Filled in by Google.'); changes.push(`State added: ${stateVal}`); }
  else add('State', true, '', 'missing', '', 'Add the state.');
  const finalState = items[items.length - 1].value;

  // 7. PIN code
  let gPin = g('postal_code');
  if (!gPin && useG && !pin) gPin = await pinAt(gc.location);
  const suggest = gPin && gPin !== pin ? ` Google suggests ${gPin}.` : '';
  if (pin) {
    // The customer's PIN is kept unless it is impossible (wrong format, does not exist, other state).
    if (!/^[1-9]\d{5}$/.test(pin)) {
      add('PIN code', true, pin, 'problem', gPin, `"${pin}" is not a valid PIN code. A PIN code has exactly 6 digits.${suggest}`);
    } else if (ip.valid === false) {
      add('PIN code', true, pin, 'problem', gPin, `PIN code ${pin} does not exist in India Post records.${suggest}`);
    } else if (ip.valid && finalState && !looselyEqual(ip.state, finalState)) {
      add('PIN code', true, pin, 'problem', gPin, `PIN code ${pin} belongs to ${ip.district}, ${ip.state} — not ${finalState}.${suggest}`);
    } else if (outside?.area && outside.pin && outside.pin !== pin && norm(text).includes(norm(outside.area))) {
      // The customer named an area that Google places in a different PIN — likely a PIN typo.
      add('PIN code', true, pin, 'problem', pin, `The customer wrote "${outside.area}", which Google places in PIN ${outside.pin}, not ${pin}. Confirm the PIN with the customer.`);
    } else {
      const confirm = ip.valid ? `India Post confirms: ${ip.district} district.` : 'India Post check was not available right now.';
      add('PIN code', true, pin, 'ok', pin, outside
        ? `${confirm} Kept the customer's PIN. Note: the only match Google knows is in ${outside.area || 'another area'}${outside.pin ? `, PIN ${outside.pin}` : ''} — confirm with the customer if unsure.`
        : confirm);
    }
  } else if (gPin) {
    const ip = await indiaPost(gPin);
    if (ip.valid === false || (ip.valid && finalState && !looselyEqual(ip.state, finalState))) {
      add('PIN code', true, '', 'missing', '', "Google's guess did not match India Post records, so it was not used.");
    } else {
      add('PIN code', true, '', 'fixed', gPin, ip.valid ? `Filled in by Google. India Post confirms: ${ip.district} district.` : 'Filled in by Google.');
      changes.push(`PIN code added: ${gPin}`);
    }
  } else add('PIN code', true, '', 'missing', '', 'Add the 6-digit PIN code.');
  const pinItem = items[items.length - 1];

  // Final address
  const parts = [fixedText];
  const addPart = v => { if (v && !norm(parts.join(' ')).includes(norm(v))) parts.push(v); };
  const byLabel = l => items.find(i => i.label === l);
  if (byLabel('Building / society / street').status === 'fixed') addPart(byLabel('Building / society / street').value);
  if (byLabel('Landmark').status === 'fixed') addPart(byLabel('Landmark').value);
  addPart(byLabel('Area / locality').value);
  addPart(finalCity);
  addPart(finalState);
  let correctedAddress = parts.join(', ');
  if (pinItem.value && !fixedText.includes(pinItem.value)) correctedAddress += ` - ${pinItem.value}`;

  // Verdict
  const problems = items.filter(i => i.status === 'problem');
  const missing = items.filter(i => i.required && i.status === 'missing');
  let verdict, title, message;
  if (problems.length) {
    verdict = 'CHECK_MANUALLY'; title = 'A person should check this';
    message = problems.map(p => p.note).join(' ');
  } else if (missing.length) {
    verdict = 'ASK_CUSTOMER'; title = 'Ask the customer';
    message = `The courier can't deliver without: ${missing.map(m => m.label.toLowerCase()).join(', ')}.`;
  } else if (changes.length || items.some(i => i.status === 'fixed')) {
    verdict = 'FIXED'; title = 'Ready to ship after Google’s fixes';
    message = 'Some details were missing or misspelt. Google fixed them. Have a quick look at the changes before shipping.'
      + (confidence === 'Medium' ? ' Google was only partly sure, so check carefully.' : '');
  } else {
    verdict = 'READY'; title = 'Ready to ship';
    message = 'This address has everything a courier needs.';
  }

  return {
    verdict, title, message, confidence, confidenceWhy, correctedAddress, changes, checklist: items, landmarks,
    map: useG ? gc.location : null,
    technical: { addressValidation: av.raw, geocoding: gc.raw || gc.error },
  };
}

// ── Location check ───────────────────────────────────────────────────────────

function parseCoords(s) {
  let t = String(s);
  try { t = decodeURIComponent(t); } catch { /* keep raw */ }
  const patterns = [
    /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/,
    /[?&](?:q|query|ll|destination|daddr|center)=(?:loc:)?\s*(-?\d{1,2}\.\d+)\s*,\s*\+?(-?\d{1,3}\.\d+)/i,
    /\/place\/(-?\d{1,2}\.\d+)\s*,\s*\+?(-?\d{1,3}\.\d+)/,
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/,
    /^\s*(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)\s*$/,
  ];
  for (const p of patterns) { const m = t.match(p); if (m) return { lat: +m[1], lng: +m[2] }; }
  return null;
}

const ALLOWED_HOST = /(^|\.)(google\.(com|co\.in)|goo\.gl|share\.google)$/i;

// Short links (maps.app.goo.gl) only reveal coordinates after their redirects.
async function coordsFromLink(link) {
  const direct = parseCoords(link);
  if (direct) return direct;
  let url;
  try { url = new URL(link.trim()); } catch { throw new UserError('That is not a Google Maps link or a pair of coordinates.'); }
  for (let i = 0; i < 5; i++) {
    if (!['http:', 'https:'].includes(url.protocol) || !ALLOWED_HOST.test(url.hostname)) {
      throw new UserError('Only Google Maps links are supported.');
    }
    const c = parseCoords(url.toString());
    if (c) return c;
    const r = await fetch(url.toString(), { redirect: 'manual', timeout: 8000, headers: { 'User-Agent': 'Mozilla/5.0' } });
    const loc = r.headers.get('location');
    if (!loc) break;
    url = new URL(loc, url);
  }
  // share.google links end on a Google Search page for the place name, with no coordinates.
  const name = ALLOWED_HOST.test(url.hostname) && url.pathname === '/search' && url.searchParams.get('q');
  if (name) return { placeName: name.slice(0, 200) };
  throw new UserError("Couldn't find a location in this link. In Google Maps, long-press the pin and copy the numbers shown (like 21.1702, 72.8311).");
}

const PRECISION = {
  ROOFTOP: ['Exact building', 'Google knows the exact building at this spot.'],
  RANGE_INTERPOLATED: ['Close', 'Google knows the street, and estimated the spot on it.'],
  GEOMETRIC_CENTER: ['Approximate', 'Google only knows the street or area around this spot.'],
  APPROXIMATE: ['Rough area only', 'Google only knows the general area here.'],
};

async function checkLocation({ lat, lng, link, flat = '', cityHint = '' }) {
  let coords = link ? await coordsFromLink(link) : { lat: Number(lat), lng: Number(lng) };
  let warning = '';
  if (coords?.placeName) {
    const place = coords.placeName;
    cityHint = cityHint.trim();
    const g = await geocodeText([place, cityHint].filter(Boolean).join(', '));
    if (g.error) throw new UserError(`This link only shares a place name ("${place}"), and Google could not find it. Type the city and try again.`);
    if (cityHint && !g.comps.some(c => looselyEqual(c.name, cityHint))) {
      warning = `This link only shares a place name ("${place}"). Google could not find it in ${cityHint} — the result below is somewhere else, so do NOT use it. Ask the customer to share "Current location" on WhatsApp instead.`;
    } else if (cityHint) {
      warning = `This link only shares a place name ("${place}"), not the exact spot. Google found it in ${cityHint}. Check on the map that it's the right place.`;
    } else {
      warning = `This link only shares a place name ("${place}"), not the exact spot. Many places can have this name, so Google picked one. Type the customer's city below and check again to be sure.`;
    }
    coords = { lat: g.location.lat, lng: g.location.lng };
  }
  if (!coords || !Number.isFinite(coords.lat) || !Number.isFinite(coords.lng) ||
      Math.abs(coords.lat) > 90 || Math.abs(coords.lng) > 180 || (coords.lat === 0 && coords.lng === 0)) {
    throw new UserError('Please give a valid location (a Google Maps link, or latitude and longitude).');
  }
  const d = await getJson(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${coords.lat},${coords.lng}&region=in&language=en&key=${apiKey()}`);
  if (d.status === 'ZERO_RESULTS') throw new UserError('Google has no address for this location.');
  if (d.status !== 'OK') throw new Error(`Google Geocoding: ${d.error_message || d.status}`);

  const results = d.results;
  const first = type => {
    for (const r of results) {
      const c = r.address_components.find(x => x.types.includes(type));
      if (c && c.long_name !== 'Unnamed Road') return c.long_name;
    }
    return '';
  };
  const main = results.find(r => !r.types.includes('plus_code')) || results[0];
  const [precision, precisionWhy] = PRECISION[main.geometry.location_type] || ['Unknown', ''];

  const v = {
    building: first('premise') || first('street_number'),
    street: first('route'),
    subArea: first('sublocality_level_2') || first('sublocality_level_3') || first('neighborhood'),
    area: first('sublocality_level_1'),
    city: first('locality'),
    district: first('administrative_area_level_3') || first('administrative_area_level_2'),
    state: first('administrative_area_level_1'),
    pin: first('postal_code'),
    nearby: first('point_of_interest') || first('establishment'),
  };
  const [landmarks, ip] = await Promise.all([
    nearbyLandmarks(coords, 500),
    v.pin ? indiaPost(v.pin) : { valid: null },
  ]);
  const nearest = landmarks.list?.find(p => !looselyEqual(p.name, v.building));
  if (nearest) v.nearby = nearest.name;
  if (v.nearby && (looselyEqual(v.nearby, v.street) || looselyEqual(v.nearby, v.building))) v.nearby = '';
  const others = (landmarks.list || []).filter(p => p !== nearest).slice(0, 3);

  const details = [
    ['Building / house name', v.building, 'From the map. May be the building next door if the pin is not exact.'],
    ['Street / road', v.street, ''],
    ['Sub-area', v.subArea, ''],
    ['Area / locality', v.area, ''],
    ['Nearest landmark', v.nearby && nearest ? `${v.nearby} — ${nearest.type}, ${nearest.metres} m away` : v.nearby,
      landmarks.error || (others.length ? `Other places nearby: ${others.map(p => `${p.name} (${p.metres} m)`).join(', ')}` : '')],
    ['City', v.city, ''],
    ['District', v.district, ''],
    ['State', v.state, ''],
    ['PIN code', v.pin, ip.valid ? `India Post confirms: ${ip.district} district. Post offices: ${ip.offices.slice(0, 3).join(', ')}` : ''],
    ['Plus code', d.plus_code?.compound_code || '', 'A short code for this exact spot. Some couriers accept it.'],
  ].map(([label, value, note]) => ({ label, value, note: value || label === 'Nearest landmark' ? note : '' }));

  const missing = [];
  if (!flat.trim()) missing.push("Flat / house number — a map pin can't show which flat or floor. Ask the customer.");
  if (!v.area && !v.subArea) missing.push('Area / locality — Google did not find one here.');
  if (!v.city) missing.push('City — Google did not find one here.');
  if (!v.pin) missing.push('PIN code — Google did not find one here.');

  const parts = [];
  const addPart = x => { if (x && !parts.some(p => looselyEqual(p, x))) parts.push(x); };
  // If the customer named their own building, the map's building is only a neighbour.
  const customerNamedBuilding = /[a-z]{3,}/i.test(flat.replace(HOUSE_RE, ' ').replace(/\b(flat|house|no|floor)\b/gi, ''));
  const mapBuilding = v.building && customerNamedBuilding && !looselyEqual(flat, v.building) ? `Near ${v.building}` : v.building;
  [flat.trim(), mapBuilding, v.street, v.subArea, v.area, v.nearby ? `Near ${v.nearby}` : '', v.city, v.state].forEach(addPart);
  let finalAddress = parts.join(', ');
  if (v.pin) finalAddress += ` - ${v.pin}`;

  return {
    lat: coords.lat, lng: coords.lng, precision, precisionWhy, details, missing, finalAddress, warning,
    ready: missing.length === 0 && !warning,
    technical: results.slice(0, 5),
  };
}

module.exports = { triage, checkAddress, checkLocation, UserError };
