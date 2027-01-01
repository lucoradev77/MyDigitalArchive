from contextlib import closing
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import app


class CleanInstallTests(unittest.TestCase):
    def test_new_database_has_no_preloaded_archive_content(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            database = Path(temporary_directory) / "archive.sqlite3"
            with patch.object(app, "DB_PATH", database):
                app.init_db()
                with closing(app.get_conn()) as connection:
                    for table in ("binders", "tools", "reminders", "ocr_docs", "todos"):
                        with self.subTest(table=table):
                            self.assertEqual(
                                connection.execute(
                                    f"SELECT COUNT(*) FROM {table}"
                                ).fetchone()[0],
                                0,
                            )


if __name__ == "__main__":
    unittest.main()
