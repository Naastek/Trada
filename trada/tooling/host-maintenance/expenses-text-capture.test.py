import importlib.util
import unittest
import tempfile
from pathlib import Path
import hashlib
s = importlib.util.spec_from_file_location('dedup', Path(__file__).with_name('project-backup-dedup.py'))
m = importlib.util.module_from_spec(s)
s.loader.exec_module(m)

class TextCapture(unittest.TestCase):
    def test_old_attachment_archive_is_not_recaptured(self):
        for declared in (False, True):
            with self.subTest(declared=declared), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp).resolve()
                source = root / 'daily-20261108-v4'
                source.mkdir(mode=0o700)
                metadata = 'project=trada\nkind=daily\n' + ('expenses_attachments=excluded\n' if declared else '')
                (source / 'metadata.env').write_text(metadata)
                attachment = source / 'expenses-uploads.tar.gz'
                attachment.write_bytes(b'original backup attachment')
                (source / 'SHA256SUMS').write_text(''.join(hashlib.sha256(p.read_bytes()).hexdigest() + '  ' + p.name + '\n' for p in (source / 'metadata.env', attachment)))
                repo = m.Repository('trada')
                repo.daily = root
                repo.run = lambda *args, **kwargs: self.fail('must refuse before touching restic')
                with self.assertRaisesRegex(ValueError, 'Expenses'):
                    repo.capture(source.name)
                self.assertEqual(attachment.read_bytes(), b'original backup attachment')

if __name__ == '__main__':
    unittest.main()
