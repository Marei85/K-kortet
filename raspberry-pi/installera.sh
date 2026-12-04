#!/usr/bin/env bash
# Gör en Raspberry Pi till Kökortets väntrumsskärm.
#
# Kör som den vanliga användaren (inte root) på en nyinstallerad
# Raspberry Pi OS med skrivbord (Bookworm eller senare):
#
#   bash installera.sh
#
# Annan adress än standard:
#
#   KOKORTET_URL="https://exempel.se/#skarm" bash installera.sh
#
# Skriptet går att köra igen; det skriver över sina egna filer.
set -euo pipefail

URL="${KOKORTET_URL:-https://marei85.github.io/K-kortet/#skarm}"
OMSTART="${KOKORTET_OMSTART:-04:00}"   # nattlig omstart, TT:MM

if [ "$(id -u)" -eq 0 ]; then
  echo "Kör skriptet som din vanliga användare, inte med sudo. Det frågar själv efter sudo när det behövs." >&2
  exit 1
fi
case "$OMSTART" in
  [0-2][0-9]:[0-5][0-9]) ;;
  *) echo "KOKORTET_OMSTART ska vara TT:MM, till exempel 04:00." >&2; exit 1 ;;
esac

echo "Kökortet väntrumsskärm: $URL"

# --- Chromium ----------------------------------------------------------
if command -v chromium-browser >/dev/null 2>&1; then
  CHROMIUM=chromium-browser
elif command -v chromium >/dev/null 2>&1; then
  CHROMIUM=chromium
else
  echo "Installerar Chromium ..."
  sudo apt-get update -qq
  sudo apt-get install -y -qq chromium-browser || sudo apt-get install -y -qq chromium
  CHROMIUM=$(command -v chromium-browser || command -v chromium)
fi

# --- Startskript som öppnar väntrumsskärmen ----------------------------
mkdir -p "$HOME/.local/bin" "$HOME/.config/autostart" "$HOME/.config/kokortet"
LAUNCHER="$HOME/.local/bin/kokortet-skarm"
cat > "$LAUNCHER" <<EOF
#!/usr/bin/env bash
# Startar Kökortets väntrumsskärm i helskärm. Skapad av installera.sh.
URL="$URL"
PROFIL="\$HOME/.config/kokortet/chromium"

# bara en kopia åt gången, även om två autostarter slår till samtidigt
mkdir -p "\$PROFIL"
exec 9>"\$PROFIL.lock"
flock -n 9 || exit 0

# vänta upp till två minuter på nätet, så att skärmen inte startar med ett fel
for _ in \$(seq 1 60); do
  curl -fsI --max-time 3 "https://marei85.github.io/" >/dev/null 2>&1 && break
  sleep 2
done

# Bara själva väntrumsskärmen ska synas: kioskläge i helskärm, utan adressfält,
# flikar, menyer, översättningsrad eller "Återställ sidor?". Om Chromium
# kraschar startas den om direkt, så att skrivbordet aldrig blir kvar på TV:n.
PREFS="\$PROFIL/Default/Preferences"
while true; do
  # en strömavbrottsomstart ska inte ge rutan "Återställ sidor?"
  if [ -f "\$PREFS" ]; then
    sed -i 's/"exited_cleanly":false/"exited_cleanly":true/; s/"exit_type":"[A-Za-z]*"/"exit_type":"Normal"/' "\$PREFS"
  fi
  $CHROMIUM \\
    --kiosk --start-fullscreen "\$URL" \\
    --user-data-dir="\$PROFIL" \\
    --noerrdialogs --disable-infobars --no-first-run --no-default-browser-check \\
    --disable-session-crashed-bubble --hide-crash-restore-bubble \\
    --disable-translate --disable-features=Translate,TranslateUI \\
    --disable-pinch --overscroll-history-navigation=0 \\
    --autoplay-policy=no-user-gesture-required \\
    --password-store=basic \\
    --check-for-update-interval=31536000 \\
    --ozone-platform-hint=auto
  sleep 3
done
EOF
chmod +x "$LAUNCHER"

# --- Autostart: XDG (alla skrivbord) och labwc ----------------------------
cat > "$HOME/.config/autostart/kokortet-skarm.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Kökortet väntrumsskärm
Exec=$LAUNCHER
X-GNOME-Autostart-enabled=true
EOF
if [ -d "$HOME/.config/labwc" ] || [ -d /etc/xdg/labwc ]; then
  mkdir -p "$HOME/.config/labwc"
  touch "$HOME/.config/labwc/autostart"
  grep -q 'kokortet-skarm' "$HOME/.config/labwc/autostart" || echo "$LAUNCHER &" >> "$HOME/.config/labwc/autostart"
fi

# --- Automatisk inloggning till skrivbordet -----------------------------
if command -v raspi-config >/dev/null 2>&1; then
  echo "Ställer in automatisk inloggning och stänger av skärmsläckaren ..."
  sudo raspi-config nonint do_boot_behaviour B4 || true   # skrivbord, inloggad automatiskt
  sudo raspi-config nonint do_blanking 1 || true          # 1 = släck aldrig skärmen
fi

# --- Muspekaren (X11). Under Wayland: koppla ur musen. -------------------
if [ "${XDG_SESSION_TYPE:-}" = "x11" ]; then
  sudo apt-get install -y -qq unclutter >/dev/null 2>&1 || true
  cat > "$HOME/.config/autostart/kokortet-unclutter.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Dölj muspekaren
Exec=unclutter -idle 1 -root
EOF
fi

# --- Nattlig omstart, så att skärmen alltid har senaste versionen ---------
TIMME=$((10#${OMSTART%%:*})); MINUT=$((10#${OMSTART##*:}))
echo "$MINUT $TIMME * * * root /sbin/shutdown -r now" | sudo tee /etc/cron.d/kokortet-omstart >/dev/null
sudo chmod 644 /etc/cron.d/kokortet-omstart

echo
echo "Klart. Starta om med:  sudo reboot"
echo "Efter omstarten visar TV:n väntrumsskärmen i helskärm, med ljud via HDMI."
echo "Pi:n startar om varje natt kl. $OMSTART."
echo "Ta bort allt igen:  bash $(dirname "$0")/avinstallera.sh"
