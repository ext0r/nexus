# Claude's desktop: a sandboxed Linux desktop (XFCE, Firefox) that Jarvis drives through computer use.
# No Nexus code, secrets or data in here: it reaches the internet and nothing of Nexus but the worker calling its agent.
FROM debian:trixie-slim

ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      xvfb x11-utils dbus-x11 xfce4 xfce4-terminal mousepad \
      x11vnc novnc websockify \
      firefox-esr xdotool imagemagick python3 \
      fonts-dejavu-core fonts-noto-color-emoji ca-certificates \
 && (apt-get purge -y xfce4-screensaver light-locker || true) \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 1000 --shell /bin/bash claude

COPY agent.py /opt/agent/agent.py
COPY start.sh /opt/agent/start.sh
RUN chmod 0755 /opt/agent/start.sh

USER claude
WORKDIR /home/claude
EXPOSE 6080 8000
CMD ["/opt/agent/start.sh"]
