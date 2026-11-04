"""Release lock bytes must survive Git checkout without changing their hash."""
import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile


spec = importlib.util.spec_from_file_location(
    "native_builder",
    Path(__file__).resolve().parents[1] / "scripts" / "build-native-runtime.py",
)
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class NativeRuntimeLockTests(unittest.TestCase):
    def test_lock_is_canonical_and_hashes_actual_wheel_bytes(self):
        with tempfile.TemporaryDirectory(prefix="memex-lock-test-") as directory:
            root = Path(directory)
            wheel = root / "sample_package-1.0-py3-none-any.whl"
            with zipfile.ZipFile(wheel, "w") as archive:
                archive.writestr(
                    "sample_package-1.0.dist-info/METADATA",
                    "Name: sample_package\nVersion: 1.0\n",
                )
            lock = root / "requirements.lock"
            with patch.object(builder, "LOCK", lock):
                builder.write_lock([wheel])
                first = lock.read_bytes()
                builder.write_lock([wheel])
            self.assertEqual(first, lock.read_bytes())
            self.assertNotIn(b"\r", first)
            expected = hashlib.sha256(wheel.read_bytes()).hexdigest()
            self.assertIn(f"sample-package==1.0 --hash=sha256:{expected}\n".encode(), first)
            self.assertEqual(builder.sha256(lock), hashlib.sha256(first).hexdigest())


if __name__ == "__main__":
    unittest.main()
