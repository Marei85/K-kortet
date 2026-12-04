#!/usr/bin/env bash
# Tar bort det som installera.sh lade till. Chromium och automatisk inloggning lämnas kvar.
set -euo pipefail

# stoppa skärmen som körs nu (startskriptet startar annars om Chromium)
pkill -f "$HOME/.local/bin/kokortet-skarm" 2>/dev/null || true
pkill -f "user-data-dir=$HOME/.config/kokortet/chromium" 2>/dev/null || true

rm -f "$HOME/.local/bin/kokortet-skarm" \
      "$HOME/.config/autostart/kokortet-skarm.desktop" \
      "$HOME/.config/autostart/kokortet-unclutter.desktop"
if [ -f "$HOME/.config/labwc/autostart" ]; then
  sed -i '/kokortet-skarm/d' "$HOME/.config/labwc/autostart"
fi
sudo rm -f /etc/cron.d/kokortet-omstart
rm -rf "$HOME/.config/kokortet"

echo "Kökortets väntrumsskärm är borttagen. Starta om med:  sudo reboot"
