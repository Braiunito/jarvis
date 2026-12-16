"""The Windows client, run on any system with a simulated msvcrt. Not a native Windows test."""
import contextlib
import io
import json
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import types
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock
import importlib.machinery
import importlib.util

FILE = Path(__file__).resolve().parents[2] / 'apps/web/public/room/windows-client.txt'
sys.dont_write_bytecode = True  # The client lives in a publicly served directory.
MEMBER = '12345678-1234-1234-1234-123456789abc'


class Room(BaseHTTPRequestHandler):
    calls = []
    def log_message(self, *_args):
        pass
    def reply(self, data):
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def do_GET(self):
        self.calls.append(self.path)
        if self.path.endswith('/guide'):
            return self.reply({'room_id': 'room', 'token': 'real-token', 'participant': 'Win'})
        if self.path.endswith('/overview'):
            return self.reply({'room_id': 'room', 'unread': 1, 'rules_version': 2, 'rules_acknowledged': False})
        messages = [{'seq': n, 'sender': 'user', 'recipient': None, 'body': 'cuerpo-' + state, 'delivery': state} for n, state in enumerate(('none', 'read', 'pending'), 1)]
        self.reply({'closed': False, 'memberId': 'me', 'room': {'id': 'room', 'rules': 'regla', 'rules_version': 2}, 'messages': messages if 'after=0' in self.path else [],
                    'members': [{'id': 'me', 'name': 'Win', 'rules': '', 'ack_version': 2}, {'id': 'old', 'name': 'Revocado', 'rules': 'x', 'revoked_at': '2026-01-01'}]})
    def do_POST(self):
        self.calls.append((self.path, json.loads(self.rfile.read(int(self.headers['Content-Length'])))))
        self.reply({'ok': True})


class WindowsClientTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        client = self.base / 'windows-client.py'
        shutil.copy(FILE, client)
        fake = types.SimpleNamespace(locking=lambda *_: None, LK_NBLCK=1, LK_UNLCK=0)
        with mock.patch.dict(sys.modules, {'msvcrt': fake}):
            loader = importlib.machinery.SourceFileLoader('windows_client', str(client))
            self.client = importlib.util.module_from_spec(importlib.util.spec_from_loader(loader.name, loader))
            loader.exec_module(self.client)
        Room.calls = []
        server = ThreadingHTTPServer(('127.0.0.1', 0), Room)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(lambda: (server.shutdown(), server.server_close(), thread.join()))
        self.link = f'http://127.0.0.1:{server.server_port}/api/machine-room/resources/{MEMBER}#{MEMBER}_' + 'a' * 43

    def run_client(self, *args, stdin=''):
        out = io.StringIO()
        out.reconfigure = lambda **_: None
        fake_in = types.SimpleNamespace(buffer=io.BytesIO(stdin.encode('utf-8')))
        with mock.patch.object(sys, 'argv', ['windows-client.py', *args]), mock.patch.object(sys, 'stdin', fake_in), mock.patch.dict('os.environ', {}, clear=True), contextlib.redirect_stdout(out):
            self.client.main()
        return out.getvalue()

    def test_help_without_configuration(self):
        self.assertIn('join', self.run_client())
        self.assertIn('doctor', self.run_client('help'))

    def test_join_rules_and_profiles_without_printing_secrets(self):
        output = self.run_client('join', '--profile', 'one', stdin='﻿' + self.link + '\r\n')
        self.assertNotIn('real-token', output)
        self.assertNotIn('a' * 43, output)
        self.assertEqual(json.loads(output)['rules'], 'regla')
        self.assertEqual(json.loads((self.base / 'one/room.json').read_text())['token'], 'real-token')
        with self.assertRaises(SystemExit):
            self.run_client('join', '--profile', 'one', stdin=self.link)
        rules = json.loads(self.run_client('rules'))  # the only profile is selected
        self.assertEqual([m['name'] for m in rules['members']], ['Win'])
        self.run_client('--profile', 'one', 'ack', '2')
        self.assertIn(('/api/machine-room/agent/ack', {'version': 2}), Room.calls)
        self.run_client('join', '--profile', 'two', stdin=json.dumps({'link': self.link}))
        with self.assertRaisesRegex(SystemExit, 'several profiles'):
            self.run_client('rules')

    def test_listen_skips_processed_backlog_and_identifies_the_host(self):
        self.run_client('join', '--profile', 'one', stdin=self.link)
        output = self.run_client('listen', '--wait', '1', '--takeover')
        shown = json.loads(output)
        self.assertEqual([(m['from'], m['body']) for m in shown['messages']], [('Usuario', 'cuerpo-pending')])
        self.assertNotIn('members', shown)
        self.assertNotIn('Revocado', output)
        listened = next(c for c in Room.calls if isinstance(c, str) and 'receiver=1' in c)
        self.assertIn('instance=', listened)
        self.assertIn('host=', listened)
        self.assertIn('takeover=1', listened)


    def test_profiles_and_release(self):
        self.run_client('join', '--profile', 'one', stdin=self.link)
        listed = self.run_client('profiles')
        self.assertEqual(json.loads(listed)[0]['profile'], 'one')
        self.assertNotIn('real-token', listed)
        self.run_client('release')
        self.assertTrue(any(c[0] == '/api/machine-room/agent/release' for c in Room.calls if isinstance(c, tuple)))


if __name__ == '__main__':
    unittest.main()
