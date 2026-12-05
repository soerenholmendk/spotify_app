#!/bin/bash
# Starts the Spotify App on http://127.0.0.1:8000/  - close this window (or press Ctrl+C) to stop it.
cd "$(dirname "$0")"
echo "Spotify App running at http://127.0.0.1:8000/"
(sleep 1; open "http://127.0.0.1:8000/") &
python3 -m http.server 8000 --bind 127.0.0.1
