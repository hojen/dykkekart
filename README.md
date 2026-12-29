# Dykkekart – Ishavsbyen dykkerklubb

Et kart over dykkesteder i Tromsø og omegn, for medlemmer av klubben. Medlemmer
logger inn med navn og klubbkode, og kan se, legge inn og oppdatere steder med
dybde, forhold og praktisk info som parkering, adkomst og hvordan man kommer
seg inn og ut av vannet.

**Kartet ligger på <https://hojen.github.io/dykkekart/>** og er bygget inn på
<https://www.isdykk.no/dykkekart>.

## Slik er det bygget

Siden er ren HTML, CSS og JavaScript uten byggesteg. Den ligger på GitHub Pages,
og dataene ligger i en Supabase-database.

| Fil | Innhold |
|---|---|
| `index.html` | Markup: toppfelt, kart, panel, skjema og dialoger |
| `style.css` | All stil, med lyst og mørkt tema |
| `app.js` | Liste, detaljvisning, skjema og innlogging |
| `map.js` | Kartet (Leaflet), bakgrunnskartene og markørene |
| `db.js` | All kontakt med Supabase |
| `coords.js` | Tolking og formatering av koordinater |
| `config.js` | Adressen og den offentlige nøkkelen til Supabase |
| `database.sql` | Tabeller, regler og funksjoner i databasen |
| `.github/workflows/vekker.yml` | Daglig jobb som holder databasen våken |

Bakgrunnskartene kommer fra Kartverket (kart, sjøkart og gråtone) og Esri (flyfoto).

## Innlogging med klubbkode

Medlemmer skriver navnet sitt og klubbkoden, én gang per mobil eller PC. Det
trengs ingen e-post eller passord. Bak kulissene får nettleseren en anonym
bruker i Supabase, og riktig klubbkode gir den brukeren en profil.

| | Uten innlogging | Medlem | Administrator |
|---|---|---|---|
| Se dykkestedene | | ✓ | ✓ |
| Legge inn og endre steder | | ✓ | ✓ |
| Slette steder | | Bare egne | Alle |
| Bytte klubbkode | | | ✓ |

Den som logger inn med **administratorkoden** i stedet for klubbkoden, blir
administrator.

Låsen sitter i databasen, ikke bare i nettsiden: uten medlemsinnlogging gir
den verken fra seg dykkesteder eller navn.

## For administratorer

Dette gjøres i Supabase, under **SQL Editor**:

- **Se kodene:** `select * from private.club;`
- **Bytte administratorkode:** `update private.club set admin_code = 'ny-lang-kode' where only_row;`
- **Fjerne et medlem:** slett brukeren under **Authentication → Users**.
- **Hente fram gammel tekst** etter en endring eller sletting:
  `select * from private.site_history order by changed_at desc;`

Klubbkoden for medlemmer byttes enklest på selve nettsiden: logg inn med
administratorkoden, trykk på navnet ditt øverst og skriv inn ny kode.

## Vekkeren

Gratisplanen i Supabase setter et prosjekt på pause etter en uke uten trafikk.
Derfor stiller en jobb på GitHub databasen et spørsmål hver morgen. Du finner
den under **Actions → Vekker**.

- **GitHub slår av jobben** etter 60 dager uten endringer i kodelageret, og
  sender en e-post først. Trykk *Enable workflow* under Actions for å slå den på igjen.
- **Hvis kartet likevel står stille:** åpne prosjektet i Supabase og trykk *Restore project*.

## På isdykk.no

Siden `/dykkekart` på isdykk.no (Squarespace) viser kartet med denne koden i en
kodeblokk:

```html
<p style="text-align:center"><a href="https://hojen.github.io/dykkekart/" target="_blank" rel="noopener">Åpne kartet i full skjerm</a></p>
<iframe src="https://hojen.github.io/dykkekart/" title="Dykkekart" allow="geolocation; clipboard-write" style="width:100%; height:85vh; min-height:520px; border:0;"></iframe>
```

`allow` gjør at posisjonsknappen og «Kopier lenke» virker i rammen.

På iPhone glemmer Safari innloggingen i rammen når nettleseren lukkes, fordi
kartet ligger på en annen adresse enn isdykk.no. Åpnet i full skjerm husker
den innloggingen. Får kartet en adresse under isdykk.no, for eksempel
`kart.isdykk.no`, gjelder det samme i rammen.

## Oppdatere siden

Endre filen på GitHub (blyanten øverst til høyre i filen) og velg
*Commit changes*. Siden oppdateres etter et minutt eller to.
