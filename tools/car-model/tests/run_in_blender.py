"""Runs the tests that need Blender's Python: blender -b --factory-startup --python tests/run_in_blender.py"""
import sys
import unittest
from pathlib import Path

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here.parent / "model"))
suite = unittest.defaultTestLoader.discover(str(here), pattern="blender_test_*.py")
result = unittest.TextTestRunner(verbosity=1, stream=sys.stdout).run(suite)
print("BLENDER TESTS", "OK" if result.wasSuccessful() else "FAILED", result.testsRun)
sys.exit(0 if result.wasSuccessful() else 1)
