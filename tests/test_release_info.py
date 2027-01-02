import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import release_info


class ReleaseInfoTests(unittest.TestCase):
    def test_numeric_version_order(self):
        self.assertGreater(release_info.version_parts("v1.10.0"), release_info.version_parts("1.9.9"))

    def test_new_release(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            (path / "VERSION").write_text("1.0.4", encoding="utf-8")
            with patch.object(release_info, "_cache", None), patch.object(
                release_info, "urlopen", return_value=io.BytesIO(b'{"tag_name":"v1.0.5"}')
            ):
                result = release_info.release_status(path)
            self.assertTrue(result["update_available"])
            self.assertEqual(result["latest"], "1.0.5")

    def test_offline(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            (path / "VERSION").write_text("1.0.4", encoding="utf-8")
            with patch.object(release_info, "_cache", None), patch.object(
                release_info, "urlopen", side_effect=OSError("offline")
            ):
                result = release_info.release_status(path)
            self.assertIsNone(result["latest"])
            self.assertFalse(result["update_available"])


if __name__ == "__main__":
    unittest.main()
