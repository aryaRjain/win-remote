# WinRemote

A lightweight, self-hosted **Windows** remote-control web app — the Windows twin of [MacRemote](https://github.com/aryaRjain/mac-remote) with the same UI and features, built with **zero `node-gyp` native addons** (`express`, `ws`, `qrcode-terminal` + two tiny C# helpers compiled using Windows' built-in `.NET Framework csc.exe`).

## Features
- **Trackpad (`Pad`):** smooth rAF-batched cursor & scroll, tap/double-tap, 2-finger right-click, 3-finger swipes (Task View, Show Desktop, Switch Virtual Desktops), Drag Lock, sensitivity tuning.
- **Screen (`Screen`):** live JPEG stream (`ack`-paced `<canvas>`), **Snap on Tap**, **Snapshot**, multi-monitor switcher, pinch-to-zoom, exact coordinate mapping.
- **Macro Decks (`Deck`):** customizable one-tap buttons, workflows, auto-switching by active window, Export/Import JSON.
- **File Transfer (`Files`):** streaming uploads to `%USERPROFILE%\Downloads\WinRemote`, downloads with HTTP `Range` support, traversal/symlink guards, safe previews, Reveal in Explorer.
- **Keys & Clipboard History (`Keys`):** Unicode typing, sticky modifiers, volume/media keys, searchable clipboard history with Pin & Pause.
- **System Health Strip & Running Apps:** Battery, CPU, RAM, Disk, Network/Tailscale IP, switch/quit open windows.

## Quick Start on Windows 10 / 11

```bat
npm install
npm start
```

Or simply double-click **`Start-WinRemote.bat`** (and **`Stop-WinRemote.bat`** to stop).

- `npm start` automatically compiles `win-input.cs` and `win-stream.cs` using built-in `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe` (no Visual Studio required!).
- No macOS-style Accessibility / Screen Recording permission prompts needed on Windows.
- Scan the QR code printed in the console with your phone.

## Remote Access via Tailscale
1. Install Tailscale on both Windows and your phone.
2. Run:
   ```powershell
   .\Start-Tailscale.ps1
   ```
3. Open your private `https://<pc>.ts.net/` URL on your phone.

## License
[MIT](LICENSE)
