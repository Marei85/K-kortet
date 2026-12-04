# Väntrumsskärm på Raspberry Pi

Gör en Raspberry Pi 4 eller 5 bakom TV:n till Kökortets väntrumsskärm: helskärm vid start, ljud via HDMI, ingen skärmsläckare och omstart varje natt.

## Installera

1. Installera **Raspberry Pi OS med skrivbord** med Raspberry Pi Imager. Ställ in wifi och användare där.
2. Kopiera mappen `raspberry-pi` till Pi:n och kör som den vanliga användaren:
   ```
   bash installera.sh
   ```
3. Starta om: `sudo reboot`. TV:n visar väntrumsskärmen.

Valfritt: `KOKORTET_OMSTART=05:30 bash installera.sh` ändrar tiden för nattlig omstart (standard 04:00).
Ta bort allt igen med `bash avinstallera.sh`.

## Bara skärmen syns

Chromium startar i kioskläge. Det syns inget adressfält, inga flikar eller menyer, ingen översättningsrad och ingen ruta om att återställa sidor.
Kraschar Chromium startar skriptet om den inom några sekunder, så skrivbordet blir aldrig kvar på TV:n.
Bara under uppstarten syns skrivbordet en kort stund, medan Pi:n väntar på nätet.

**Underhåll:** eftersom skärmen startar om sig själv går den inte att stänga med tangentbordet. Logga in via SSH och kör `bash avinstallera.sh`, eller `pkill -f kokortet-skarm; pkill chromium` för att stänga den tills nästa omstart.

## Ljud

När en kund ropas spelar TV:n en kort, glad signal via HDMI. Namnen läses inte upp.
Skriptet låter Chromium spela ljud direkt, så ingen behöver trycka på skärmen.
Ljudet slås på och av i personalvyn. Där finns också **Testa signalen på TV:n** för att ställa in volymen.

## Muspekaren

Koppla ur musen när skärmen är igång. Under Wayland, standard på Pi 4 och 5, kan skriptet inte dölja pekaren själv.
