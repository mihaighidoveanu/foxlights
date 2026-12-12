"""Entry point of the packaged FoxLights Ear service (PyInstaller); see foxlight_laptop/ear.py."""
import multiprocessing

if __name__ == "__main__":
    multiprocessing.freeze_support()
    from foxlight_laptop.ear import main
    main()
