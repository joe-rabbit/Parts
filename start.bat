@echo off
rem Serves the keys folder so the UI can read pixels from ../sample-images
cd /d "%~dp0"
start "" http://localhost:8080/frontend/
python -m http.server 8080
