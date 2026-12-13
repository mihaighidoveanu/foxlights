# FoxLights Ear — the sound-desk app

FoxLights Ear runs on the laptop at the sound desk. It listens to the music, finds the beat
and the mood with the AI, and sends them to the show server, which keeps the crowd's phones in time.
The organizer screen lives on the server (`/organizer`); this app only listens.

## For the crew

**Install**

- **Mac:** open `FoxLights Ear.dmg` and drag the app to Applications. The first time, macOS says
  it can't check the app: open **System Settings → Privacy & Security**, scroll down and click
  **Open Anyway**. When asked, allow the microphone (that is how it hears the sound desk).
- **Windows:** double-click `FoxLights Ear Setup.exe`. If a blue "Windows protected your PC" box
  appears, click **More info → Run anyway**. It installs and opens by itself, with a desktop shortcut.

**Before the show**

1. Plug the sound desk into the laptop (USB audio interface or line-in).
2. Open FoxLights Ear. It connects to the live show by itself. The first time, open **Settings**, paste
   the organizer key and pick the sound desk input. ("Another show" is only for testing on another server.)
3. Press **Start**. Next time it starts listening by itself when opened.

The very first start needs internet for a few minutes: it downloads the AI once (the Digital
processing light is yellow meanwhile). Do this before show day; after that it works offline,
except for the connection to the show itself.

**During the show** keep the window open. Three lights say how it is going:

| Light | Green | Yellow | Red |
|---|---|---|---|
| Sound desk | hearing music | silence for a while (is the music playing?) | input unplugged; it reconnects by itself when plugged back |
| Show connection | connected | reconnecting | can't reach the show, or the organizer key was refused |
| Digital processing | keeping up | the AI is slow; a faster laptop would help | the AI can't keep up |

It fixes cables and network drops by itself. It only asks you (Settings opens on its own) when
it needs a decision, such as a wrong key or the input missing for a minute while others are available.
If the laptop is offline, the phones keep the last beat and colours.

Closing the window while it listens asks first. The laptop doesn't go to sleep while the app is open.
Logs: Mac `~/Library/Logs/FoxLights Ear/`, Windows `%APPDATA%\FoxLights Ear\logs\`.

## For developers

The app is an Electron window (`main.js`) around the Python listening service
`src/laptop/foxlight_laptop/ear.py`, which serves the page and does the work.

```bash
cd src/laptop && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt pyinstaller
cd ../ear-app && npm install
npm start                 # window running the service from src/laptop/.venv
npm run dist              # pack the AI with PyInstaller, then build the installer for this OS
```

Without the window: `cd src/laptop && .venv/bin/python -m foxlight_laptop.ear` opens the same page in a browser.

Installers for both systems are built by the **FoxLights Ear installers** GitHub Action
(Actions tab → Run workflow, or push a tag `ear-v*`). The Mac build there is for Apple Silicon;
for an Intel Mac, run `npm run dist` on an Intel Mac. The apps are not code-signed, hence the
"Open Anyway" / "Run anyway" step. They are about 1 GB because the AI is inside.
