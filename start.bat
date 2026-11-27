@echo off
rem OptiSense Part Inspector: starts the inspection server and opens the UI.
cd /d "%~dp0"
python -c "import fastapi, uvicorn, cv2, multipart" 2>nul || python -m pip install -r backend\requirements.txt
start "" http://localhost:8080/
python -m backend --port 8080
pause
