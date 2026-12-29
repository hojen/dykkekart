// Dykkekart: liste, detaljvisning, skjema og innlogging med klubbkode.
//
// Et dykkested er en rad fra tabellen «sites», brukt som den er. Feltene i
// skjemaet heter det samme som kolonnene, så ingenting må oversettes.

import { START_VIEW } from './config.js';
import { parseCoord, formatDecimal, formatDegreesMinutes, distanceKm } from './coords.js';
import { L, createMap, addLocateButton, pinIcon, parkingIcon, flagIcon } from './map.js';
import * as db from './db.js';

// ---------- Valgene i skjemaet og filtrene ----------

const TYPES = ['Vrak', 'Vegg', 'Blomsterdykk', 'Båtdykk', 'Landdykk', 'Strømdykk', 'Tareskog', 'Grunne/rev', 'Makro', 'Nattdykk'];
const BOTTOM = ['Sand', 'Skjellsand', 'Mudder/silt', 'Stein', 'Fjell/svaberg', 'Tare', 'Ålegras', 'Bratt skråning'];
const ENTRY_TYPES = ['Strand', 'Svaberg', 'Steinfylling', 'Trapp eller stige', 'Kai eller brygge', 'Fra båt'];

// Nivåer lagres som tall. Plass 0 betyr «ikke oppgitt».
const DIFFICULTY = ['', 'Lett', 'Middels', 'Krevende', 'Ekspert'];
const CERTIFICATION = ['', 'Open Water (CMAS*)', 'Advanced (CMAS**)', 'Dypdykk (inntil 40 m)', 'Teknisk (deko/trimix)'];
const CURRENT = ['', 'Lite eller ingen', 'Moderat', 'Sterk'];
const TRAFFIC = ['', 'Lite', 'Moderat', 'Mye'];

// Valgene som [verdi, tekst] per feltnavn. Nivå 0 er bare med når det har en tekst.
const asOptions = (labels) => labels.map((label) => [label, label]);
const asLevels = (labels, unknown) => labels.map((label, level) => [level, label || unknown]).filter(([, label]) => label);
const CHOICES = {
  types: asOptions(TYPES),
  bottom: asOptions(BOTTOM),
  entry_types: asOptions(ENTRY_TYPES),
  difficulty: asLevels(DIFFICULTY),
  certification: asLevels(CERTIFICATION),
  current_strength: asLevels(CURRENT, 'Vet ikke'),
  boat_traffic: asLevels(TRAFFIC, 'Vet ikke'),
};

// ---------- Tilstand og små hjelpere ----------

const state = {
  status: 'loading',  // 'loading' | 'locked' (ikke logget inn) | 'ready' | 'error'
  sites: [],
  profile: null,      // { id, name, is_admin } når du er logget inn som medlem
  view: 'list',       // 'list' | 'detail' | 'form'
  selectedId: null,   // stedet som vises eller redigeres
  here: null,         // din posisjon, når du har bedt om den
};

const DRAFT_KEY = 'dykkekart.draft';

const $ = (selector) => document.querySelector(selector);
const panel = $('#panel');
const filtersForm = $('#filters');
const siteForm = $('#site-form');
const joinDialog = $('#join-dialog');
const accountDialog = $('#account-dialog');

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const formatNumber = (value) => String(Math.round(value * 10) / 10).replace('.', ',');
const lines = (...parts) => parts.filter(Boolean).join('\n');
const listText = (items) => new Intl.ListFormat('nb', { type: 'conjunction' }).format(items);

const findSite = (id) => state.sites.find((site) => site.id === id);
const hasParking = (site) => site.parking_lat != null;
const canDelete = (site) => Boolean(state.profile) && (state.profile.is_admin || site.created_by === state.profile.id);

function depthText({ depth_min: min, depth_max: max, depth_plus: deeper }) {
  if (min != null && max != null) return `${formatNumber(min)}–${formatNumber(max)}${deeper ? '+' : ''} m`;
  if (max != null) return deeper ? `${formatNumber(max)}+ m` : `ned til ${formatNumber(max)} m`;
  if (min != null) return `fra ${formatNumber(min)} m`;
  return '';
}

function debounce(callback, milliseconds) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => callback(...args), milliseconds);
  };
}

let toastTimer;
function toast(message, actionLabel, action) {
  const box = $('#toast');
  box.replaceChildren(message);
  if (actionLabel) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = actionLabel;
    button.addEventListener('click', () => {
      box.hidden = true;
      action();
    });
    box.append(button);
  }
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, actionLabel ? 9000 : 3500);
}

async function copyText(text, confirmation) {
  try {
    await navigator.clipboard.writeText(text);
    toast(confirmation);
  } catch {
    toast('Kunne ikke kopiere.');
  }
}

function scrollPanelToTop() {
  panel.scrollTop = 0;                                               // bred skjerm: panelet ruller selv
  if (panel.getBoundingClientRect().top < 0) panel.scrollIntoView(); // smal skjerm: hele siden ruller
}

// ---------- Kartet ----------

const map = createMap('map', START_VIEW);
const siteMarkers = L.layerGroup().addTo(map);
const formMarkers = L.layerGroup().addTo(map);

addLocateButton(
  map,
  (here) => {
    state.here = here;
    render();
    toast('Listen er sortert etter avstand fra deg.');
  },
  () => toast('Fikk ikke tilgang til posisjonen din.'),
);

map.on('moveend', () => {
  if (readFilters().inView) render();
});

function renderMarkers(sites) {
  siteMarkers.clearLayers();
  for (const site of sites) {
    const selected = site.id === state.selectedId;
    L.marker(site, { icon: pinIcon(site.difficulty, selected), title: site.name, zIndexOffset: selected ? 1000 : 0 })
      .bindTooltip(escapeHtml(site.name), { permanent: true, direction: 'right', offset: [12, 0], className: 'map-label' })
      .on('click', () => {
        if (state.view !== 'form') navigate(`#sted-${site.id}`);
      })
      .addTo(siteMarkers);
  }
  const shown = state.view === 'detail' && findSite(state.selectedId);
  if (shown && hasParking(shown)) {
    L.marker([shown.parking_lat, shown.parking_lng], { icon: parkingIcon, interactive: false, keyboard: false })
      .addTo(siteMarkers);
  }
}

function fitMapToSites() {
  if (state.sites.length) map.fitBounds(state.sites.map((site) => [site.lat, site.lng]), { padding: [50, 50], maxZoom: 11 });
}

function flyTo(site) {
  const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  map.flyTo(site, Math.max(map.getZoom(), 13), { animate, duration: 0.8 });
}

// ---------- Listen og filtrene ----------

function readFilters() {
  const data = new FormData(filtersForm);
  return {
    search: data.get('search').trim().toLowerCase(),
    types: data.getAll('types'),
    difficulties: data.getAll('difficulty').map(Number),
    certification: Number(data.get('certification')),
    inView: data.has('in_view'),
  };
}

function matchesFilters(site, { search, types, difficulties, certification }) {
  if (types.length && !types.some((type) => site.types.includes(type))) return false;
  if (difficulties.length && !difficulties.includes(site.difficulty)) return false;
  if (certification && site.certification > certification) return false;
  if (search && !`${site.name} ${site.area}`.toLowerCase().includes(search)) return false;
  return true;
}

function renderList(matching, filters) {
  const bounds = map.getBounds();
  const byName = (a, b) => a.name.localeCompare(b.name, 'nb');
  const byDistance = (a, b) => distanceKm(state.here, a) - distanceKm(state.here, b);
  const shown = matching
    .filter((site) => !filters.inView || bounds.contains(site))
    .sort(state.here ? byDistance : byName);

  const total = state.sites.length;
  const noun = total === 1 ? 'dykkested' : 'dykkesteder';
  const count = shown.length === total ? total : `${shown.length} av ${total}`;
  const isFiltering = filters.search || filters.types.length || filters.difficulties.length || filters.certification || filters.inView;
  $('#list-title').textContent = total ? `${count} ${noun}` : 'Dykkesteder';
  $('#reset-filters').hidden = !isFiltering;
  $('#site-list').innerHTML = shown.map(listItemHtml).join('');
  $('#list-message').textContent = listMessage(shown.length);

  // Uten innlogging vises bare meldingen og knappen for å logge inn
  const locked = state.status === 'locked';
  filtersForm.classList.toggle('locked', locked);
  $('#unlock').hidden = !locked;
}

function listItemHtml(site) {
  const distance = state.here && `${formatNumber(distanceKm(state.here, site))} km`;
  const facts = [distance, site.area, depthText(site), site.types.slice(0, 3).join(', ')].filter(Boolean).join(' · ');
  return `
    <li>
      <button type="button" class="site-item${site.id === state.selectedId ? ' selected' : ''}" data-id="${site.id}">
        <i class="dot difficulty-${site.difficulty}"></i>
        <span><strong>${escapeHtml(site.name)}</strong><small>${escapeHtml(facts)}</small></span>
      </button>
    </li>`;
}

function listMessage(shownCount) {
  if (state.status === 'loading') return 'Laster dykkesteder …';
  if (state.status === 'locked') return 'Dykkekartet er for medlemmer av Ishavsbyen dykkerklubb. Logg inn med navn og klubbkode for å se dykkestedene.';
  if (state.status === 'error') return 'Kunne ikke hente dykkestedene. Sjekk nettforbindelsen og last siden på nytt.';
  if (!state.sites.length) return 'Ingen dykkesteder ennå. Legg inn det første!';
  if (!shownCount) return 'Ingen steder passer filtrene.';
  return '';
}

// ---------- Detaljvisningen ----------

function renderDetail() {
  const site = findSite(state.selectedId);
  if (!site) return navigate(''); // stedet er slettet mens det var åpent
  $('#detail').innerHTML = detailHtml(site);
}

function detailHtml(site) {
  const [lat, lng] = hasParking(site) ? [site.parking_lat, site.parking_lng] : [site.lat, site.lng];
  const directions = `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
  const visibility = site.visibility != null ? `ca. ${formatNumber(site.visibility)} m` : '';

  return `
    <button type="button" class="back-link" data-action="back">← Alle dykkesteder</button>
    <h2>${escapeHtml(site.name)}</h2>
    ${site.area ? `<p class="subtitle">${escapeHtml(site.area)}</p>` : ''}
    <div class="tags">
      ${site.difficulty ? `<span class="tag strong"><i class="dot difficulty-${site.difficulty}"></i>${DIFFICULTY[site.difficulty]}</span>` : ''}
      ${site.certification ? `<span class="tag strong">Anbefalt: ${CERTIFICATION[site.certification]}</span>` : ''}
      ${site.types.map((type) => `<span class="tag">${escapeHtml(type)}</span>`).join('')}
    </div>
    <div class="button-row">
      <a class="button primary" href="${directions}" target="_blank" rel="noopener">
        ${hasParking(site) ? 'Rutebeskrivelse til parkering' : 'Rutebeskrivelse'} ↗
      </a>
      <button type="button" class="button" data-action="share">Kopier lenke</button>
    </div>

    <div class="figures">
      ${figureHtml('Dybde', escapeHtml(depthText(site)))}
      ${figureHtml('Typisk sikt', visibility)}
      ${figureHtml('Strøm', levelHtml(site.current_strength, CURRENT))}
      ${figureHtml('Båttrafikk', levelHtml(site.boat_traffic, TRAFFIC))}
    </div>
    ${site.current_note ? `<p><strong>Strøm:</strong> ${escapeHtml(site.current_note)}</p>` : ''}
    ${site.traffic_note ? `<p><strong>Båttrafikk:</strong> ${escapeHtml(site.traffic_note)}</p>` : ''}

    <h3>Praktisk</h3>
    ${practicalHtml(site)}

    <h3>Under vann</h3>
    <dl>
      ${factHtml('Beskrivelse', site.description)}
      ${factHtml('Bunnforhold', lines(site.bottom.join(', '), site.bottom_note))}
    </dl>

    <h3>Posisjon</h3>
    <p class="coordinates">${formatDecimal(site.lat, site.lng)}<span>${formatDegreesMinutes(site.lat, site.lng)}</span></p>
    <div class="button-row">
      <button type="button" class="button" data-action="copy">Kopier</button>
      <a class="button" href="https://www.google.com/maps/search/?api=1&query=${site.lat},${site.lng}" target="_blank" rel="noopener">Google Maps ↗</a>
      <a class="button" href="https://www.yr.no/nb/kyst/oversikt/${site.lat.toFixed(4)},${site.lng.toFixed(4)}" target="_blank" rel="noopener">Kystvarsel på Yr ↗</a>
    </div>

    <p class="meta">${escapeHtml(metaText(site))}</p>
    <div class="button-row">
      <button type="button" class="button primary" data-action="edit">Rediger</button>
      ${canDelete(site) ? '<button type="button" class="button" data-action="delete">Slett</button>' : ''}
    </div>`;
}

// Parkering, adkomst og inn/ut av vannet vises alltid, med en oppfordring om å fylle inn det som mangler
function practicalHtml(site) {
  const parkingPosition = hasParking(site) && `Merket med P i kartet: ${formatDecimal(site.parking_lat, site.parking_lng)}`;
  const walk = site.walk_m != null && `Ca. ${formatNumber(site.walk_m)} m å gå fra parkeringen til vannet.`;
  const facts = [
    ['Parkering', lines(site.parking, parkingPosition)],
    ['Adkomst', lines(walk, site.access)],
    ['Inn og ut av vannet', lines(site.entry_types.join(', '), site.entry)],
  ];
  const missing = facts.filter(([, text]) => !text).map(([label]) => label.toLowerCase());
  const nudge = missing.length
    ? `<p class="nudge">Mangler info om ${listText(missing)}. Har du vært her?
         <button type="button" class="link" data-action="edit">Legg til det du vet</button></p>`
    : '';
  const other = site.other ? factHtml('Annet å vite', site.other) : '';
  return `${nudge}<dl>${facts.map(([label, text]) => factHtml(label, text)).join('')}${other}</dl>`;
}

function factHtml(label, text) {
  return text
    ? `<dt>${label}</dt><dd>${escapeHtml(text)}</dd>`
    : `<dt>${label}</dt><dd class="muted">Ikke oppgitt</dd>`;
}

function figureHtml(label, valueHtml) {
  return `<div><span>${label}</span><strong>${valueHtml || '–'}</strong></div>`;
}

// Tre streker som fylles etter nivået, og navnet på nivået
function levelHtml(level, names) {
  if (!level) return '';
  const bars = [1, 2, 3].map((step) => `<i${step <= level ? ' class="on"' : ''}></i>`).join('');
  return `<span class="level"><span class="bars">${bars}</span>${names[level]}</span>`;
}

function metaText(site) {
  const date = (iso) => new Date(iso).toLocaleDateString('nb-NO', { day: 'numeric', month: 'short', year: 'numeric' });
  const by = (person) => (person ? ` av ${person.name}` : '');
  return [
    `Lagt inn ${date(site.created_at)}${by(site.creator)}`,
    site.source && `hentet fra ${site.source}`,
    site.updated_at && `sist endret ${date(site.updated_at)}${by(site.editor)}`,
  ].filter(Boolean).join(', ');
}

const DETAIL_ACTIONS = {
  back: () => navigate(''),
  share: () => copyText(location.href, 'Lenken til stedet er kopiert.'),
  copy: (site) => copyText(
    `${formatDecimal(site.lat, site.lng)}\n${formatDegreesMinutes(site.lat, site.lng)}`,
    'Koordinatene er kopiert.',
  ),
  edit: (site) => requireMember(() => openForm(site.id)),
  delete: removeSite,
};

async function removeSite(site) {
  if (!confirm(`Slette «${site.name}»? Stedet fjernes for alle som bruker kartet.`)) return;
  try {
    await db.deleteSite(site.id);
    await loadSites();
    navigate('');
    toast(`«${site.name}» er slettet.`, 'Angre', () => restoreSite(site));
  } catch {
    toast('Kunne ikke slette stedet.');
  }
}

async function restoreSite(site) {
  try {
    await db.restoreSite(site);
    await loadSites();
    navigate(`#sted-${site.id}`);
  } catch {
    toast('Kunne ikke legge stedet tilbake.');
  }
}

// ---------- Skjemaet ----------

const TEXT_FIELDS = ['name', 'area', 'description', 'bottom_note', 'current_note', 'traffic_note', 'parking', 'access', 'entry', 'other'];
const NUMBER_FIELDS = { depth_min: 400, depth_max: 400, visibility: 100, walk_m: 10000 }; // felt og høyeste tillatte verdi
const LIST_FIELDS = ['types', 'bottom', 'entry_types'];
const LEVEL_FIELDS = ['difficulty', 'certification', 'current_strength', 'boat_traffic'];

// Koordinatfeltene: kolonnene de lagres i, markøren i kartet og hjelpeteksten
const POSITION_FIELDS = {
  position: {
    columns: ['lat', 'lng'],
    icon: flagIcon,
    hint: 'Lim inn fra Google Maps, Norgeskart eller GPS, eller velg i kartet. Desimalgrader, grader og minutter og UTM fungerer.',
  },
  parking_position: {
    columns: ['parking_lat', 'parking_lng'],
    icon: parkingIcon,
    hint: 'Gir rutebeskrivelse helt fram til parkeringen og en P i kartet.',
  },
};

let picking = null; // koordinatfeltet som venter på et klikk i kartet

function openForm(siteId = null) {
  state.view = 'form';
  state.selectedId = siteId;
  $('#form-title').textContent = siteId ? 'Rediger dykkested' : 'Nytt dykkested';
  fillForm(siteId ? findSite(siteId) : JSON.parse(localStorage.getItem(DRAFT_KEY)) ?? {});
  showFormErrors([]);
  render();
  scrollPanelToTop();
  siteForm.elements.name.focus({ preventScroll: true });
}

function closeForm(siteId) {
  setPicking(null);
  formMarkers.clearLayers();
  state.view = 'list';
  navigate(siteId ? `#sted-${siteId}` : '');
}

function fillForm(site) {
  siteForm.reset();
  for (const field of siteForm.elements) {
    const value = site[field.name];
    if (field.type === 'checkbox') field.checked = (value ?? []).includes(field.value);
    else if (field.type === 'radio') field.checked = Number(field.value) === (value ?? 0);
    else if (field.name) field.value = typeof value === 'number' ? formatNumber(value) : value ?? '';
  }
  for (const [name, { columns: [lat, lng] }] of Object.entries(POSITION_FIELDS)) {
    siteForm.elements[name].value = site[lat] != null ? `${site[lat]}, ${site[lng]}` : '';
  }
  showPositions();
}

function readForm() {
  const data = new FormData(siteForm);
  const text = (name) => data.get(name).trim();
  const site = {};
  for (const name of TEXT_FIELDS) site[name] = text(name);
  for (const name of Object.keys(NUMBER_FIELDS)) site[name] = text(name) ? Number(text(name).replace(',', '.')) : null;
  for (const name of LIST_FIELDS) site[name] = data.getAll(name);
  for (const name of LEVEL_FIELDS) site[name] = Number(data.get(name) ?? 0);
  for (const [name, { columns: [lat, lng] }] of Object.entries(POSITION_FIELDS)) {
    const point = parseCoord(text(name));
    site[lat] = point ? Number(point.lat.toFixed(6)) : null;
    site[lng] = point ? Number(point.lng.toFixed(6)) : null;
  }
  return site;
}

// Gir en liste med [feltnavn, melding] for det som må rettes
function validate(site) {
  const errors = [];
  if (!site.name) errors.push(['name', 'Gi stedet et navn.']);
  if (site.lat == null) errors.push(['position', 'Legg inn gyldige koordinater, eller velg punktet i kartet.']);
  if (siteForm.elements.parking_position.value.trim() && site.parking_lat == null) {
    errors.push(['parking_position', 'Forstår ikke koordinatene for parkeringen.']);
  }
  if (!site.difficulty) errors.push(['difficulty', 'Velg vanskelighetsgrad.']);
  for (const [name, highest] of Object.entries(NUMBER_FIELDS)) {
    if (site[name] != null && !(site[name] >= 0 && site[name] <= highest)) {
      errors.push([name, 'Dybde, sikt og gangavstand skrives som tall i meter.']);
    }
  }
  if (site.depth_min != null && site.depth_max != null && site.depth_min > site.depth_max) {
    errors.push(['depth_max', 'Maks dybde kan ikke være mindre enn «dybde fra».']);
  }
  return errors;
}

// Viser meldingene nederst i skjemaet, markerer feltene og setter fokus i det første.
// Et feltnavn kan være null når feilen ikke gjelder ett bestemt felt.
function showFormErrors(errors) {
  const message = $('#form-error');
  message.textContent = [...new Set(errors.map(([, text]) => text))].join(' ');
  message.hidden = !errors.length;

  const fields = errors.map(([name]) => siteForm.elements[name]).filter(Boolean)
    .map((field) => (field instanceof RadioNodeList ? field[0] : field)); // en gruppe med valg: det første
  for (const field of siteForm.elements) field.removeAttribute('aria-invalid');
  for (const field of fields) field.setAttribute('aria-invalid', 'true');
  fields[0]?.focus();
}

// Viser hva koordinatfeltene ble tolket som, og setter flyttbare markører i kartet
function showPositions(panTo) {
  formMarkers.clearLayers();
  for (const [name, { icon, hint }] of Object.entries(POSITION_FIELDS)) {
    const text = siteForm.elements[name].value.trim();
    const point = parseCoord(text);
    const hintElement = $(`#${name}-hint`);
    if (!text) {
      hintElement.textContent = hint;
      hintElement.className = 'hint';
    } else if (!point) {
      hintElement.textContent = 'Forstår ikke formatet. Eksempel: 69.6503, 18.9560';
      hintElement.className = 'hint error';
    } else {
      hintElement.textContent = `✓ ${formatDecimal(point.lat, point.lng)}  ·  ${formatDegreesMinutes(point.lat, point.lng)}`;
      hintElement.className = 'hint ok';
      L.marker(point, { icon, draggable: true })
        .on('dragend', (event) => setPosition(name, event.target.getLatLng()))
        .addTo(formMarkers);
      if (name === panTo && !map.getBounds().pad(-0.1).contains(point)) map.setView(point, Math.max(map.getZoom(), 13));
    }
  }
}

function setPosition(name, { lat, lng }) {
  siteForm.elements[name].value = formatDecimal(lat, lng);
  showPositions();
  saveDraft();
}

function setPicking(name) {
  picking = name;
  map.getContainer().classList.toggle('picking', Boolean(name));
  for (const button of siteForm.querySelectorAll('[data-pick]')) {
    button.textContent = button.dataset.pick === name ? 'Klikk i kartet …' : 'Velg i kartet';
  }
}

// Et halvferdig nytt sted tas vare på, så det ikke går tapt om siden lukkes
function saveDraft() {
  if (!state.selectedId) localStorage.setItem(DRAFT_KEY, JSON.stringify(readForm()));
}

async function saveForm() {
  const site = readForm();
  const errors = validate(site);
  showFormErrors(errors);
  if (errors.length) return;

  const saveButton = $('#save');
  const editingId = state.selectedId;
  saveButton.disabled = true;
  try {
    let id = editingId;
    if (editingId) {
      await db.updateSite(editingId, site);
    } else {
      id = await db.insertSite(site);
      localStorage.removeItem(DRAFT_KEY);
    }
    await loadSites();
    closeForm(id);
    toast(editingId ? 'Endringene er lagret.' : 'Dykkestedet er lagt inn.');
  } catch {
    showFormErrors([[null, 'Kunne ikke lagre. Sjekk nettforbindelsen, og at du fortsatt er logget inn.']]);
  } finally {
    saveButton.disabled = false;
  }
}

// ---------- Medlemmer ----------

let afterJoin = null; // det du var i ferd med å gjøre da innloggingen dukket opp

// Kjører handlingen med en gang for medlemmer, ellers etter innlogging med klubbkoden
function requireMember(action) {
  if (state.profile) return action();
  afterJoin = action;
  openJoinDialog();
}

function openJoinDialog() {
  showJoinError('');
  joinDialog.showModal();
}

function showJoinError(message) {
  $('#join-error').textContent = message;
  $('#join-error').hidden = !message;
}

async function join() {
  const { name, code } = Object.fromEntries(new FormData($('#join-form')));
  try {
    const profile = await db.joinClub(name.trim(), code);
    if (!profile) return showJoinError('Klubbkoden stemmer ikke. Sjekk koden og prøv igjen.');

    state.profile = profile;
    const action = afterJoin; // nullstilles når dialogen lukkes
    joinDialog.close();
    await openMap();
    toast(`Velkommen, ${profile.name}!`);
    action?.();
  } catch {
    showJoinError('Noe gikk galt. Prøv igjen om litt.');
  }
}

function openAccountDialog() {
  const { name, is_admin: isAdmin } = state.profile;
  $('#account-name').textContent = `Du er logget inn som ${name}${isAdmin ? ' (administrator)' : ''}.`;
  $('#club-code-form').hidden = !isAdmin;
  accountDialog.showModal();
}

async function changeClubCode(form) {
  try {
    await db.setClubCode(new FormData(form).get('code'));
    form.reset();
    toast('Klubbkoden er byttet. Del den nye koden med medlemmene.');
  } catch {
    toast('Kunne ikke bytte klubbkode.');
  }
}

async function signOut() {
  await db.signOut();
  state.profile = null;
  accountDialog.close();
  if (state.view === 'form') closeForm();
  await openMap();
  toast('Du er logget ut.');
}

// ---------- Visninger og navigasjon ----------
// Adressen bestemmer hva som vises: #sted-<id> er ett dykkested, ellers listen.

function render() {
  const filters = readFilters();
  const matching = state.sites.filter((site) => matchesFilters(site, filters));
  renderMarkers(matching);
  renderList(matching, filters);
  if (state.view === 'detail') renderDetail();
  for (const section of document.querySelectorAll('[data-view]')) section.hidden = section.dataset.view !== state.view;
  $('#account').textContent = state.profile?.name ?? 'Logg inn';
}

function navigate(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

function route() {
  if (state.view === 'form') return; // skjemaet lukkes bare med Lagre eller Avbryt
  const site = findSite(location.hash.replace('#sted-', ''));
  state.selectedId = site?.id ?? null;
  state.view = site ? 'detail' : 'list';
  render();
  scrollPanelToTop();
  if (site) flyTo(site);
}

// Dykkestedene er bare for medlemmer. Uten innlogging er kartet låst.
async function loadSites() {
  if (!state.profile) {
    state.sites = [];
    state.status = 'locked';
  } else {
    try {
      state.sites = await db.fetchSites();
      state.status = 'ready';
    } catch {
      if (state.status !== 'ready') state.status = 'error'; // feiler en oppfriskning, står det gamle
    }
  }
  render();
}

// Henter stedene og viser det adressen peker på: ved oppstart og når noen logger inn eller ut
async function openMap() {
  await loadSites();
  route();
  if (!state.selectedId) fitMapToSites();
}

// ---------- Oppstart ----------

function buildChoices() {
  for (const group of document.querySelectorAll('[data-chips]')) {
    const { chips: name, type } = group.dataset;
    group.innerHTML = CHOICES[name]
      .map(([value, label]) => `<label class="chip"><input type="${type}" name="${name}" value="${escapeHtml(value)}">${escapeHtml(label)}</label>`)
      .join('');
  }
  for (const select of document.querySelectorAll('select[name]')) {
    select.insertAdjacentHTML('beforeend', CHOICES[select.name]
      .map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`)
      .join(''));
  }
}

function listen() {
  window.addEventListener('hashchange', route);

  // Filtrene. Søkefeltet står i toppfeltet, men hører til filterskjemaet.
  filtersForm.addEventListener('input', render);
  filtersForm.addEventListener('reset', () => setTimeout(render));
  $('#search').addEventListener('input', () => {
    if (state.view === 'detail') navigate('');
    else render();
  });

  // Listen og detaljvisningen
  $('#site-list').addEventListener('click', (event) => {
    const item = event.target.closest('[data-id]');
    if (item) navigate(`#sted-${item.dataset.id}`);
  });
  $('#detail').addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (action) DETAIL_ACTIONS[action](findSite(state.selectedId));
  });

  // Skjemaet
  $('#add-site').addEventListener('click', () => requireMember(openForm));
  siteForm.addEventListener('submit', (event) => {
    event.preventDefault();
    saveForm();
  });
  siteForm.addEventListener('input', saveDraft);
  const showPositionsSoon = debounce(showPositions, 350);
  for (const name of Object.keys(POSITION_FIELDS)) {
    siteForm.elements[name].addEventListener('input', () => showPositionsSoon(name));
  }
  siteForm.addEventListener('click', (event) => {
    const pick = event.target.closest('[data-pick]')?.dataset.pick;
    if (pick) {
      setPicking(picking === pick ? null : pick);
      if (picking) $('#map').scrollIntoView({ block: 'nearest' });
    }
    if (event.target.closest('[data-cancel]')) {
      if (!state.selectedId) localStorage.removeItem(DRAFT_KEY);
      closeForm(state.selectedId);
    }
  });
  map.on('click', (event) => {
    if (!picking) return;
    const name = picking;
    setPicking(null);
    setPosition(name, event.latlng);
    siteForm.elements[name].scrollIntoView({ block: 'nearest' });
    toast('Dra markøren for å finjustere.');
  });

  // Innlogging og konto
  $('#account').addEventListener('click', () => (state.profile ? openAccountDialog() : openJoinDialog()));
  $('#unlock').addEventListener('click', openJoinDialog);
  $('#join-form').addEventListener('submit', (event) => {
    event.preventDefault();
    join();
  });
  joinDialog.addEventListener('close', () => { afterJoin = null; });
  $('#club-code-form').addEventListener('submit', (event) => {
    event.preventDefault();
    changeClubCode(event.target);
  });
  $('#sign-out').addEventListener('click', signOut);
  document.addEventListener('click', (event) => event.target.closest('[data-close]')?.closest('dialog').close());
}

async function start() {
  buildChoices();
  listen();
  render();

  state.profile = await db.currentProfile().catch(() => null); // uten profil er du ikke logget inn
  await openMap();

  // Hold kartet ferskt: når noen endrer et sted, og når du kommer tilbake til fanen
  db.onSitesChanged(debounce(loadSites, 400));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) loadSites();
  });
}

start();
