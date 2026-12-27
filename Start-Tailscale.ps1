$env:HOST = "127.0.0.1"
if (-not $env:PORT) { $env:PORT = "3000" }
Write-Host "=== WinRemote via Tailscale Serve ==="
if (Get-Command tailscale -ErrorAction SilentlyContinue) {
  tailscale serve --bg "http://127.0.0.1:$($env:PORT)"
} else {
  Write-Host "Tailscale CLI not found. Install Tailscale for Windows, then run:"
  Write-Host "  tailscale serve --bg http://127.0.0.1:$($env:PORT)"
}
node scripts/build-helper.js
node server.js
