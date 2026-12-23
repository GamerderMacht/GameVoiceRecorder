"""Spricht eine Aufnahme mit einer anderen Stimme: umwandeln.py QUELLE ZIEL [STIMMPROBE]. Ohne Probe gilt die Beispielstimme."""
import sys
from pathlib import Path

import soundfile as sf
import torch

from chatterbox.vc import ChatterboxVC

torch.set_num_threads(4)
# shortcut: lädt das Modell für jede Line neu (etwa 5 s), bei sehr vielen Lines mehrere pro Aufruf umwandeln
modell = ChatterboxVC.from_local(Path(__file__).parent / "checkpoints", "cpu")
ton = modell.generate(sys.argv[1], target_voice_path=sys.argv[3] if len(sys.argv) > 3 else None)
sf.write(sys.argv[2], ton.squeeze(0).numpy(), modell.sr)
