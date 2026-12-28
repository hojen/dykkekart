// All kontakt med Supabase: dykkestedene, innlogging med klubbkode og sanntid.
// Tabeller, regler og funksjoner er beskrevet i database.sql.

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.1/+esm';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const client = createClient(SUPABASE_URL, SUPABASE_KEY);

// Stedene hentes sammen med navnet på den som la inn og den som endret sist
const SITE_COLUMNS = '*, creator:profiles!sites_created_by_fkey(name), editor:profiles!sites_updated_by_fkey(name)';

// Supabase svarer med { data, error }. Denne gir data og kaster feilen.
function unwrap({ data, error }) {
  if (error) throw error;
  return data;
}

// Når reglene i databasen stopper en endring, kommer det ingen rader tilbake
function changedRow(rows) {
  if (!rows.length) throw new Error('Ingen tilgang til å endre dette stedet');
  return rows[0];
}

// ---------- Dykkesteder ----------

export async function fetchSites() {
  return unwrap(await client.from('sites').select(SITE_COLUMNS));
}

// Gir id-en til det nye stedet
export async function insertSite(site) {
  return changedRow(unwrap(await client.from('sites').insert(site).select('id'))).id;
}

export async function updateSite(id, changes) {
  changedRow(unwrap(await client.from('sites').update(changes).eq('id', id).select('id')));
}

export async function deleteSite(id) {
  changedRow(unwrap(await client.from('sites').delete().eq('id', id).select('id')));
}

// Legger et slettet sted tilbake. Hvem og når stemples på nytt av databasen.
export function restoreSite({ creator, editor, created_by, created_at, updated_by, updated_at, ...site }) {
  return insertSite(site);
}

// Kaller callback hver gang noen legger inn, endrer eller sletter et sted
export function onSitesChanged(callback) {
  client.channel('sites')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sites' }, callback)
    .subscribe();
}

// ---------- Medlemmer ----------
// Medlemmer logger inn med navn og klubbkode. Bak kulissene får nettleseren en
// anonym Supabase-bruker, og klubbkoden gir den brukeren en profil.

async function currentUserId() {
  const { session } = unwrap(await client.auth.getSession());
  return session?.user.id ?? null;
}

// Profilen { id, name, is_admin } til den som er logget inn, ellers null
export async function currentProfile() {
  const id = await currentUserId();
  if (!id) return null;
  return unwrap(await client.from('profiles').select('id, name, is_admin').eq('id', id).maybeSingle());
}

// Gir profilen hvis klubbkoden stemmer, ellers null
export async function joinClub(name, code) {
  if (!(await currentUserId())) unwrap(await client.auth.signInAnonymously());
  const accepted = unwrap(await client.rpc('join_club', { code, display_name: name }));
  return accepted ? currentProfile() : null;
}

export async function signOut() {
  unwrap(await client.auth.signOut());
}

// Bare for administratorer
export async function setClubCode(code) {
  unwrap(await client.rpc('set_club_code', { new_code: code }));
}
