"""Protocol checks for the standalone room clients; no real rooms or agents are contacted."""
import contextlib
import importlib.machinery
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


def load_script(name, path):
    loader = importlib.machinery.SourceFileLoader(name, str(ROOT / path))
    spec = importlib.util.spec_from_loader(name, loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


class ReceiverTests(unittest.TestCase):
    def test_linux_retries_transport_receipt_without_reinjecting(self):
        receiver = load_script('linux_room_receiver', 'apps/web/public/room/receiver.txt')
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            calls = []
            receiver.queue_transport_receipt(folder, 7)
            def failing(_config, _path, payload):
                calls.append(payload)
                raise OSError('offline')
            receiver.request = failing
            receiver.flush_transport_receipts(folder, {})
            self.assertEqual(receiver.load(folder / 'pending-receipts.json')['queued'], [7])
            receiver.request = lambda _config, _path, payload: calls.append(payload) or {'ok': True}
            receiver.flush_transport_receipts(folder, {})
            self.assertEqual(receiver.load(folder / 'pending-receipts.json')['queued'], [])
            self.assertEqual(calls, [{'seq': 7, 'state': 'queued'}] * 2)

    def test_windows_read_ack_failure_does_not_advance_cursor(self):
        fake = types.ModuleType('msvcrt')
        fake.LK_NBLCK, fake.LK_UNLCK = 1, 2
        fake.locking = lambda *_: None
        with tempfile.TemporaryDirectory() as temp, patch.dict(sys.modules, {'msvcrt': fake}), patch.dict(os.environ, {'JARVIS_ROOM_CONFIG': str(Path(temp) / 'test.json')}):
            (Path(temp) / 'test.json').write_text(json.dumps({'origin': 'https://example.invalid', 'room_id': 'test', 'token': 'test'}))
            client = load_script('windows_room_client', 'apps/web/public/room/windows-client.txt')
            calls, failing = [], [True]
            def request(path, data=None):
                calls.append((path, data))
                if path.startswith('poll?'):
                    return {'closed': False, 'memberId': 'self', 'room': {'id': 'test', 'rules_version': 1}, 'members': [{'id': 'self', 'ack_version': 1}], 'messages': [{'seq': 7, 'sender': 'other', 'recipient': None}, {'seq': 8, 'sender': 'other', 'recipient': None}]}
                if data and data.get('state') == 'read' and failing[0]:
                    raise OSError('offline')
                return {'ok': True}
            client.request = request
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                client.listen()
                client.done([7])
                self.assertEqual(client.load_state()['seq'], 0)
                self.assertIn([7, 'read'], client.load_state()['pending'])
                failing[0] = False
                client.done([7])
            self.assertEqual(client.load_state()['seq'], 7)
            self.assertTrue(any('receiver=1' in path for path, _ in calls))
            self.assertFalse(any(data and data.get('seq') == 8 and data.get('state') == 'read' for _, data in calls))


if __name__ == '__main__':
    unittest.main()
