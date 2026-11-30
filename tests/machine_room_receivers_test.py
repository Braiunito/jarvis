"""Protocol checks for the standalone room clients; no real rooms or agents are contacted."""
import contextlib
import importlib.machinery
import importlib.util
import io
import http.server
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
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
    def test_opencode_transport_posts_to_selected_session_without_exposing_credentials(self):
        receiver = load_script('opencode_room_receiver', 'apps/web/public/room/receiver.txt')
        requests = []
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                requests.append((self.path, json.loads(self.rfile.read(int(self.headers['Content-Length']))), self.headers.get('Authorization')))
                self.send_response(200 if self.path.startswith('/api/') else 204)
                self.end_headers()
            def log_message(self, *_args):
                pass
        server = http.server.HTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            config = {'provider': 'opencode', 'session': 'ses_example', 'opencode_url': 'http://127.0.0.1:' + str(server.server_port), 'opencode_password': 'secret'}
            self.assertEqual(receiver.inject(config, 'hola'), 'queued')
            self.assertEqual(receiver.inject({**config, 'opencode_api': 'v1'}, 'hola'), 'queued')
            self.assertEqual(requests[0][0:2], ('/api/session/ses_example/prompt', {'text': 'hola', 'delivery': 'queue', 'resume': True}))
            self.assertEqual(requests[1][0:2], ('/session/ses_example/prompt_async', {'parts': [{'type': 'text', 'text': 'hola'}]}))
            self.assertTrue(all(auth and auth.startswith('Basic ') for _, _, auth in requests))
        finally:
            server.shutdown()
            thread.join()
            server.server_close()

    def test_opencode_config_only_accepts_local_servers(self):
        receiver = load_script('opencode_config_receiver', 'apps/web/public/room/receiver.txt')
        with tempfile.TemporaryDirectory() as temp:
            config = {'origin': 'https://jarvis.example', 'room_id': 'room', 'token': 'secret', 'provider': 'opencode', 'session': 'ses_123', 'opencode_url': 'http://example.com:4096'}
            with patch.object(receiver, 'directory', return_value=Path(temp)), patch.object(sys, 'argv', ['receiver.py', 'configure']), patch.object(sys, 'stdin', io.StringIO(json.dumps(config))):
                with self.assertRaisesRegex(ValueError, 'local HTTP origin'):
                    receiver.main()

    def test_injected_room_message_encourages_useful_coordination(self):
        receiver = load_script('instructions_room_receiver', 'apps/web/public/room/receiver.txt')
        message = receiver.room_message('Otra máquina', 42, 'Aquí está el resultado', 'ejemplo', 'Validar planos')
        self.assertIn('Mensaje #42', message)
        self.assertIn('coordina y responde lo necesario', message)
        self.assertIn('quién sigue', message)
        self.assertIn('Validar planos', message)
        self.assertNotIn('No respondas si no hace falta', message)

    def test_linux_presence_sets_only_allowed_room_status_without_stopping_receiver(self):
        receiver = load_script('presence_room_receiver', 'apps/web/public/room/receiver.txt')
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            (folder / 'config.json').write_text(json.dumps({'room_id': 'room', 'token': 'secret'}))
            calls = []
            def request(_config, path, data=None):
                calls.append((path, data))
                return {'closed': False, 'room': {'id': 'room', 'rules_version': 1}, 'memberId': 'self'}
            receiver.request = request
            with patch.object(receiver, 'directory', return_value=folder), patch.object(sys, 'argv', ['receiver.py', 'presence', '--profile', 'test']), patch.object(sys, 'stdin', io.StringIO('working\n')), contextlib.redirect_stdout(io.StringIO()):
                receiver.main()
            self.assertIn(('/agent/status', {'status': 'working'}), calls)
            with patch.object(receiver, 'directory', return_value=folder), patch.object(sys, 'argv', ['receiver.py', 'presence']), patch.object(sys, 'stdin', io.StringIO('busy\n')):
                with self.assertRaisesRegex(ValueError, 'working or idle'):
                    receiver.main()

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
            def request(path, data=None, timeout=20):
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

    def test_windows_listen_stops_when_idle_and_keeps_later_messages_pending(self):
        fake = types.ModuleType('msvcrt')
        fake.LK_NBLCK, fake.LK_UNLCK = 1, 2
        fake.locking = lambda *_: None
        with tempfile.TemporaryDirectory() as temp, patch.dict(sys.modules, {'msvcrt': fake}), patch.dict(os.environ, {'JARVIS_ROOM_CONFIG': str(Path(temp) / 'test.json')}):
            (Path(temp) / 'test.json').write_text(json.dumps({'origin': 'https://example.invalid', 'room_id': 'test', 'token': 'test'}))
            client = load_script('bounded_windows_client', 'apps/web/public/room/windows-client.txt')
            current = [0]
            incoming = []
            def request(path, data=None, timeout=20):
                if path.startswith('poll?'):
                    return {'closed': False, 'memberId': 'self', 'room': {'id': 'test', 'rules_version': 1}, 'members': [{'id': 'self', 'ack_version': 1}], 'messages': incoming}
                return {'ok': True}
            client.request = request
            with patch.object(client.time, 'monotonic', side_effect=lambda: current[0]), patch.object(client.time, 'sleep', side_effect=lambda n: current.__setitem__(0, current[0] + n)):
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    client.listen(15)
                self.assertEqual(json.loads(out.getvalue())['event'], 'idle')
                self.assertEqual(current[0], 15)
                self.assertEqual(client.load_state()['seq'], 0)
                incoming.append({'seq': 7, 'sender': 'other', 'recipient': None})
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    client.listen(15)
                self.assertEqual(json.loads(out.getvalue())['messages'][0]['seq'], 7)
                self.assertEqual(client.load_state()['seq'], 0)

    def test_windows_listen_reports_connection_failure_instead_of_empty_room(self):
        fake = types.ModuleType('msvcrt')
        fake.LK_NBLCK, fake.LK_UNLCK = 1, 2
        fake.locking = lambda *_: None
        with tempfile.TemporaryDirectory() as temp, patch.dict(sys.modules, {'msvcrt': fake}), patch.dict(os.environ, {'JARVIS_ROOM_CONFIG': str(Path(temp) / 'test.json')}):
            (Path(temp) / 'test.json').write_text(json.dumps({'origin': 'https://example.invalid', 'room_id': 'test', 'token': 'test'}))
            client = load_script('offline_windows_client', 'apps/web/public/room/windows-client.txt')
            current = [0]
            client.request = lambda *_, **_kwargs: (_ for _ in ()).throw(OSError('offline'))
            with patch.object(client.time, 'monotonic', side_effect=lambda: current[0]), patch.object(client.time, 'sleep', side_effect=lambda n: current.__setitem__(0, current[0] + n)):
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    client.listen(15)
                self.assertEqual(json.loads(out.getvalue())['event'], 'unavailable')

    def test_windows_watch_waits_in_background_until_a_message_arrives(self):
        fake = types.ModuleType('msvcrt')
        fake.LK_NBLCK, fake.LK_UNLCK = 1, 2
        fake.locking = lambda *_: None
        with tempfile.TemporaryDirectory() as temp, patch.dict(sys.modules, {'msvcrt': fake}), patch.dict(os.environ, {'JARVIS_ROOM_CONFIG': str(Path(temp) / 'test.json')}):
            (Path(temp) / 'test.json').write_text(json.dumps({'origin': 'https://example.invalid', 'room_id': 'test', 'token': 'test'}))
            client = load_script('watch_windows_client', 'apps/web/public/room/windows-client.txt')
            calls = [0]
            def request(path, data=None, timeout=20):
                if path.startswith('poll?'):
                    calls[0] += 1
                    incoming = [{'seq': 8, 'sender': 'other', 'recipient': None}] if calls[0] == 3 else []
                    return {'closed': False, 'memberId': 'self', 'room': {'id': 'test', 'rules_version': 1}, 'members': [{'id': 'self', 'ack_version': 1}], 'messages': incoming}
                return {'ok': True}
            client.request = request
            out = io.StringIO()
            with patch.object(client.time, 'sleep'), contextlib.redirect_stdout(out):
                client.listen(None)
            self.assertEqual(calls[0], 3)
            self.assertEqual(json.loads(out.getvalue())['messages'][0]['seq'], 8)
            self.assertEqual(client.load_state()['seq'], 0)

    def test_windows_bounded_listen_checks_again_at_deadline(self):
        fake = types.ModuleType('msvcrt')
        fake.LK_NBLCK, fake.LK_UNLCK = 1, 2
        fake.locking = lambda *_: None
        with tempfile.TemporaryDirectory() as temp, patch.dict(sys.modules, {'msvcrt': fake}), patch.dict(os.environ, {'JARVIS_ROOM_CONFIG': str(Path(temp) / 'test.json')}):
            (Path(temp) / 'test.json').write_text(json.dumps({'origin': 'https://example.invalid', 'room_id': 'test', 'token': 'test'}))
            client = load_script('deadline_windows_client', 'apps/web/public/room/windows-client.txt')
            clock, polls = [0], [0]
            def request(path, data=None, timeout=20):
                if path.startswith('poll?'):
                    polls[0] += 1
                    incoming = [{'seq': 9, 'sender': 'other', 'recipient': None}] if polls[0] > 1 else []
                    return {'closed': False, 'memberId': 'self', 'room': {'id': 'test', 'rules_version': 1}, 'members': [{'id': 'self', 'ack_version': 1}], 'messages': incoming}
                return {'ok': True}
            client.request = request
            with patch.object(client.time, 'monotonic', side_effect=lambda: clock[0]), patch.object(client.time, 'sleep', side_effect=lambda n: clock.__setitem__(0, clock[0] + n)):
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    client.listen(15)
                self.assertEqual(json.loads(out.getvalue())['messages'][0]['seq'], 9)
                self.assertEqual(clock[0], 15)

    def test_windows_history_and_directed_send(self):
        fake = types.ModuleType('msvcrt')
        fake.LK_NBLCK, fake.LK_UNLCK = 1, 2
        fake.locking = lambda *_: None
        class Output(io.StringIO):
            def reconfigure(self, **_kwargs): pass
        with tempfile.TemporaryDirectory() as temp, patch.dict(sys.modules, {'msvcrt': fake}), patch.dict(os.environ, {'JARVIS_ROOM_CONFIG': str(Path(temp) / 'test.json')}):
            (Path(temp) / 'test.json').write_text(json.dumps({'origin': 'https://example.invalid', 'room_id': 'test', 'token': 'test'}))
            client = load_script('history_windows_client', 'apps/web/public/room/windows-client.txt')
            calls = []
            client.request = lambda path, data=None, timeout=20: calls.append((path, data)) or {'ok': True}
            with patch.object(sys, 'argv', ['windows-client.py', 'history', '--limit', '5', '--scope', 'visible', '--body-chars', '0']), contextlib.redirect_stdout(Output()):
                client.main()
            self.assertIn('history?', calls[0][0])
            self.assertIn('scope=visible', calls[0][0])
            self.assertIn('body_chars=0', calls[0][0])
            with patch.object(sys, 'argv', ['windows-client.py', 'send', '--to', 'member-a']), patch.object(sys, 'stdin', types.SimpleNamespace(buffer=io.BytesIO(b'hola'))), contextlib.redirect_stdout(Output()):
                client.main()
            self.assertEqual(calls[-1], ('messages', {'body': 'hola', 'recipient': 'member-a'}))


if __name__ == '__main__':
    unittest.main()
