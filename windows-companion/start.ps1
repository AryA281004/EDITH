param(
  [string]$ServerUrl = "http://localhost:3000",
  [ValidateSet("whole_screen", "single_app")]
  [string]$Scope = "whole_screen"
)

$ErrorActionPreference = "Stop"
if (-not $env:EDITH_COMPANION_SECRET) {
  Write-Host "ERROR: Set EDITH_COMPANION_SECRET to match your E.D.I.T.H. server secret." -ForegroundColor Red
  exit 1
}

if (-not (Test-Path ".venv")) {
  python -m venv .venv
}
.\.venv\Scripts\Activate.ps1
pip install -q -r requirements.txt
python companion.py --server $ServerUrl --scope $Scope --save-secret
