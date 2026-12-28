$ErrorActionPreference = "Stop"
pip install -q -r requirements.txt pyinstaller
pyinstaller --onefile --name edith-windows-companion companion.py
Write-Host "Built dist\edith-windows-companion.exe" -ForegroundColor Green
