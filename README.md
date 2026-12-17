# Kökortet

Kösystem för kundmottagning med incheckning på terminal, väntrumsskärm, personalvy och kundens mobil via QR-kod. Det stöder flera anläggningar.

Systemet körs på **Cloudflare Workers**. All logik, inloggning och behörighet ligger på servern. Webbsidan innehåller inga nycklar.

## Adresser

Varje anläggning har egna länkar (`<adress>` är er Cloudflare-adress, till exempel `kokortet.<konto>.workers.dev`):

| Enhet | Adress | Inloggning |
|---|---|---|
| iPad vid entrén | `https://<adress>/kungalv/#terminal` | Aktiveras en gång av administratör (se nedan) |
| TV i loungen | `https://<adress>/kungalv/#skarm` | Nej (kör i Microsoft Edge för rösten Sofie) |
| Disk/verkstad | `https://<adress>/kungalv/#personal` | Eget konto |
| Inställningar | `https://<adress>/kungalv/#installningar` | Administratör |

Anläggningar från start: `kungalv`, `svedala`, `linkoping`, `brannbacken`. Fler läggs till under Inställningar → Anläggningar, gärna som kopia av en befintlig.

Logga aldrig in på terminalen eller TV:n. Håll inne det övre högra hörnet i en sekund för att visa menyn.

**Aktivera en terminal:** öppna terminalens adress på iPaden. Första gången visas *Aktivera terminalen*. En administratör för anläggningen skriver in sin e-post och sitt lösenord där en gång. Terminalen får då en egen nyckel som sparas på iPaden, och administratören loggas ut direkt. Bara aktiverade terminaler kan checka in kunder. Under Inställningar → Terminaler syns alla terminaler, och en borttappad eller utbytt iPad tas bort där.

## Roller

| Roll | Får |
|---|---|
| Personal | Ropa och hantera kunder på sina anläggningar |
| Anläggningsadministratör | Dessutom ändra anläggningens diskar, tjänster (på/av) och skärmtext, och lägga till personal på sina anläggningar |
| Central administratör | Allt, även gemensamma inställningar (företag, tjänster, texter, gallring) och nya anläggningar |

## Struktur

```
public/            webbsidan (statiska filer)
  index.html       sidans skal och utseende
  app.js           vyer och händelser – pratar bara med /api
  shared.js        delad logik: standardinställningar, central/lokal konfiguration
  _headers         säkerhetsrubriker (Content-Security-Policy m.m.)
  brand/           kvdbils ordmärke (SVG) och foto från designsystemet
src/
  worker.js        API: tar emot anrop, kontrollerar inloggning och behörighet
  hub.js           central Durable Object: konton, inloggningar, anläggningar, gemensam konfiguration
  site.js          en Durable Object per anläggning: dagens kö, realtid (WebSocket), gallring
  lib.js           hjälpfunktioner (lösenordshash, svar)
test/e2e.test.js   helhetstest i riktig webbläsare mot lokal server
wrangler.jsonc     Cloudflare-konfiguration
```

## Utseende: kvdbils designsystem

Utseendet följer organisationens designsystem *Kvdbil designsystem* (från kvdbils PowerPoint-mall):

- **Färger:** gult `#f5b400`, teal `#299d8f` och marinblått `#1a2030` på krämvitt `#f2efe6`. Företagsfärgerna används som ytor med marinblå text, aldrig som textfärg (minst 4,5:1 i kontrast).
- **Typsnitt:** Arial, regular och bold. Inga webbtypsnitt laddas.
- **Form:** raka hörn och inga skuggor eller toningar. Bara cirklar (avatarer, stegnummer, pilar) är runda.
- **Funktionsfältet:** det gula fältet till höger på terminalen (stegnummer `01.`–`03.`) och på väntrumsskärmen (kön).
- **Logotyp:** ordmärket ligger som SVG i `public/brand/` och används som bild, i marinblått på ljust och vitt på mörkt. Företagsnamnet visas i texter som Kvdbil; logotypen är alltid ordmärket som bild.
- **Foto:** handen med bilnyckeln från mallens startsida, på gult och förankrad i nederkanten.

## Säkerhet och personuppgifter

- **Lösenord:** hashas med PBKDF2 och 100 000 iterationer. Inloggningen spärras efter upprepade fel: per e-post och adress, per IP-adress och per e-post totalt. Svarstiden är densamma oavsett om kontot finns.
- **Lagring inom EU:** all data körs och lagras bara i Cloudflares datacenter inom EU (Durable Objects med jurisdiktionen `eu`). Förhandsadresser för nya versioner är avstängda.
- **Sessioner:** en slumpad nyckel som sparas hashad på servern och gäller i 30 dagar. Den avslutas direkt om kontot loggas ut, stängs av, tas bort eller får ändrad roll eller anläggning. Öppna personalvyer stängs då samtidigt, och kontrolleras dessutom mot inloggningen var tionde minut. Byter man sitt eget lösenord loggas alla andra enheter ut.
- **Incheckning:** bara aktiverade terminaler kan checka in, med en gräns per terminal och ett tak per anläggning och dag. Servern tar bara emot JSON, vilket stoppar formulär från andra webbplatser.
- **Behörighet:** varje anrop kontrolleras på servern mot roll och anläggning.
- **Vad publika vyer får:** terminal, TV och kundens mobil får bara kortnamn (”Anna S.”). Aldrig telefonnummer, regnummer eller efternamn, och aldrig hela kön.
- **Följlänken:** den i QR-koden är en lång slumpkod som inte går att gissa. Den skickas aldrig i en adress till servern och hamnar därför inte i loggar.
- **Mobilnummer:** raderas när besöket avslutas. Ärenden som inte avslutats rensas från personuppgifter natten efter, och gamla ärenden raderas automatiskt efter det antal dagar som står under Inställningar (standard 30).
- **Inga hemligheter i koden:** den enda hemligheten, `SETUP_CODE`, ligger som krypterad hemlighet i Cloudflare.

## Driftsättning (en gång)

1. Cloudflare → **Workers & Pages** → **Create application** → **Import a repository** → välj GitHub-repot.
   Namnet ska vara **kokortet**, samma som i `wrangler.jsonc`.
2. När första bygget är klart: Workern → **Settings** → **Variables and Secrets** → **Add**.
   Typ **Secret**, namn `SETUP_CODE`, och en kod på minst 16 tecken som du själv väljer. Spara. Startkoden spärras efter tio felaktiga försök per timme.
3. Öppna `https://<adress>/`. Ange startkoden och skapa den första centrala administratören.
   De fyra anläggningarna skapas automatiskt.

Varje push till produktionsgrenen publiceras automatiskt.

## Utveckling och test

```bash
npm install
echo "SETUP_CODE=valfri-lokal-kod" > .dev.vars      # används bara lokalt, ignoreras av git
npm run dev                                          # http://localhost:8787
npm i -D playwright && npx playwright install chromium
npm test                                             # startar en egen lokal server och kör helhetstestet
```
