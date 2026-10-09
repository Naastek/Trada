"""No production connections: optional real protocol tests require a fixed local fixture DB."""
import sys, importlib.util, os, pathlib, select, subprocess, time, unittest
from unittest.mock import patch
HERE = pathlib.Path(__file__).resolve().parent
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location('phase', HERE / 'stoka-projection-lock.py')
phase = importlib.util.module_from_spec(spec); spec.loader.exec_module(phase)

class AtomicMessage(unittest.TestCase):
 def test_atomic_fifo_write_and_fail_closed_bounds(self):
  marker = 'TRADA_DEPLOY_PROJECTION_LOCK_123_1'
  payload = phase.message('transition', marker)
  self.assertLessEqual(len(payload), 4096)
  with patch.object(phase.sys, 'argv', ['phase', 'transition', marker]), patch.object(phase.os, 'fpathconf', return_value=4096), patch.object(phase.os, 'write', return_value=len(payload)) as write:
   phase.main(); write.assert_called_once_with(8, payload)
  with patch.object(phase.sys, 'argv', ['phase', 'transition', marker]), patch.object(phase.os, 'fpathconf', return_value=1), patch.object(phase.os, 'write') as write:
   with self.assertRaises(ValueError): phase.main()
   write.assert_not_called()
  with self.assertRaises(ValueError): phase.message('transition', marker+'\nselect 1;')
  with self.assertRaises(ValueError): phase.sql('unlock-all')

@unittest.skipUnless(os.environ.get('TRADA_PROTOCOL_POSTGRES_FIXTURE') == '1', 'isolated PostgreSQL fixture not enabled')
class RealProtocol(unittest.TestCase):
 def setUp(self):
  # Never accept a supplied connection URI, host, user or database.
  self.env = {'PATH': os.environ['PATH'], 'PGHOST':'127.0.0.1', 'PGPORT':'5432', 'PGUSER':'protocol_fixture', 'PGDATABASE':'protocol_fixture', 'PGPASSWORD':'protocol-fixture-only', 'PGCONNECT_TIMEOUT':'3'}
  self.args = ['psql','-X','-qAt','-v','ON_ERROR_STOP=1']
  self.process = subprocess.Popen(self.args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=self.env)
  self.addCleanup(self.cleanup_session)
  self.send("select pg_advisory_lock(hashtext('stoka_restore'),hashtext('run')); select pg_advisory_lock(821074001); select pg_advisory_lock(821074002);")
 def cleanup_session(self):
  if not self.process.stdin.closed: self.process.stdin.close()
  try: self.process.wait(timeout=5)
  except subprocess.TimeoutExpired:
   self.process.kill();self.process.wait(timeout=5)
  for stream in [self.process.stdout,self.process.stderr]:stream.close()
 def query(self, sql):
  return subprocess.check_output(self.args+['-c',sql],env=self.env,text=True,timeout=5).strip()
 def send(self, sql, rejected=False):
  self.process.stdin.write((sql+'\n\\echo PROTOCOL_ACK\n').encode());self.process.stdin.flush()
  pending=b'';deadline=time.monotonic()+5
  while time.monotonic()<deadline:
   ready,_,_=select.select([self.process.stdout],[],[],0.1)
   if ready:
    chunk=os.read(self.process.stdout.fileno(),4096)
    if not chunk: break
    pending+=chunk
    if b'PROTOCOL_ACK\n' in pending:
     self.assertFalse(rejected,'unexpected SQL acceptance');return
  if rejected:
   self.assertNotEqual(self.process.wait(timeout=3),0);return
  self.fail('PostgreSQL protocol did not acknowledge')
 def test_transition_permits_writer_but_blocks_restore_backup_and_legacy(self):
  self.assertEqual(self.query('select pg_try_advisory_lock_shared(821074002)'), 'f')
  self.send(phase.sql('transition'));self.send(phase.sql('assert'))
  self.assertEqual(self.query('select pg_try_advisory_lock_shared(821074002)'), 't')
  for sql in ['select pg_try_advisory_lock(821074002)','select pg_try_advisory_lock(821074001)',"select pg_try_advisory_lock(hashtext('stoka_restore'),hashtext('run'))"]:
   self.assertEqual(self.query(sql),'f')
  self.process.stdin.close();self.process.wait(timeout=3)
  self.assertEqual(self.query('select pg_try_advisory_lock(821074002)'),'t')
 def test_duplicate_transition_rejected(self):
  self.send(phase.sql('transition'));self.send(phase.sql('transition'),rejected=True)
 def test_missing_backup_lock_rejected(self):
  self.send('select pg_advisory_unlock(821074001)');self.send(phase.sql('transition'),rejected=True)
 def test_extra_lock_rejected(self):
  self.send('select pg_advisory_lock(9990123)');self.send(phase.sql('transition'),rejected=True)
 def test_wrong_phase_assert_rejected(self):
  self.send(phase.sql('assert'),rejected=True)
if __name__ == '__main__': unittest.main(verbosity=2)
