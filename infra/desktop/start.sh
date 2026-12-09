#!/bin/bash
# The display, the desktop, the live view (noVNC on 6080, VNC itself only on localhost) and the action agent (8000).
# If any of them stops, the container exits and Docker restarts it.
set -u
export DISPLAY=:0
rm -f /tmp/.X0-lock
Xvfb :0 -screen 0 1280x800x24 -s 0 -nolisten tcp &  # -s 0: the screen never blanks
for _ in $(seq 1 50); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.2; done
dbus-launch --exit-with-session xfce4-session &
x11vnc -display :0 -forever -shared -nopw -localhost -rfbport 5900 -quiet -noxdamage &
websockify --web /usr/share/novnc 6080 localhost:5900 &
python3 /opt/agent/agent.py &
wait -n
exit 1
