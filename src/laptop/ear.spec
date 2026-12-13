# PyInstaller build of the FoxLights Ear service (the app window's engine).
#   .venv/bin/pyinstaller ear.spec --noconfirm      -> dist/foxlight-ear-service/
from PyInstaller.utils.hooks import collect_all, collect_submodules

datas, binaries, hidden = [("foxlight_laptop/ear.html", "foxlight_laptop")], [], []
# short test songs for demos (CC BY, see visualiser/CREDITS.md)
for song in ["Brain Dance.mp3", "Choice.ogg", "Strength of the Titans.mp3", "There is Romance.mp3", "Cloud Dancer.mp3"]:
    datas.append((f"../../visualiser/{song}", "songs"))
datas.append(("../../visualiser/CREDITS.md", "songs"))
for pkg in ["beat_this", "soundfile", "sounddevice", "soxr", "rotary_embedding_torch", "einops", "onnxruntime", "onnx"]:
    try:
        d, b, h = collect_all(pkg)
        datas += d; binaries += b; hidden += h
    except Exception:
        pass
hidden += collect_submodules("transformers.models.clap") + ["websockets", "websockets.asyncio.client", "websockets.legacy"]

a = Analysis(["ear_service.py"], pathex=["."], binaries=binaries, datas=datas, hiddenimports=hidden,
             excludes=["matplotlib", "tkinter", "IPython", "pytest", "torchvision"], noarchive=False)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name="foxlight-ear-service", console=True)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name="foxlight-ear-service")
