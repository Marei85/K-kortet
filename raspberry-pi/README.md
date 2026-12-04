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

## Ljud

När en kund ropas spelar TV:n en kort, glad signal via HDMI. Namnen läses inte upp.
Skriptet låter Chromium spela ljud direkt, så ingen behöver trycka på skärmen.
Ljudet slås på och av i personalvyn. Där finns också **Testa signalen på TV:n** för att ställa in volymen.

## Muspekaren

Koppla ur musen när skärmen är igång. Under Wayland, standard på Pi 4 och 5, kan skriptet inte dölja pekaren själv.
