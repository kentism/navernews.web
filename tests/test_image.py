"""Smoke-test the allowlisted Docker inputs without Docker or a live service."""
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


class ImageInputs(unittest.TestCase):
    def test_isolated_import(self):
        root = Path(__file__).resolve().parents[1]
        rules = (root / ".dockerignore").read_text().splitlines()
        with tempfile.TemporaryDirectory() as folder:
            for line in (root / "Dockerfile").read_text().splitlines():
                if not line.startswith("COPY "):
                    continue
                for source in line.split()[1:-1]:
                    if "!" + source in rules:
                        shutil.copy(root / source, folder)
                    elif "!" + source + "/" in rules:
                        shutil.copytree(root / source, Path(folder) / source)
            subprocess.run([sys.executable, "-I", "-B", "-c",
                            "import sys; sys.path.insert(0, '.'); import main; assert main.app"],
                           cwd=folder, check=True)
