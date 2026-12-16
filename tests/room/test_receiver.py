import contextlib
import importlib.machinery
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from functools import partial
from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock

FILE = Path(__file__).resolve().parents[2] / 'apps/web/public/room/receiver.txt'
sys.dont_write_bytecode = True  # The client lives in a publicly served directory.
loader = importlib.machinery.SourceFileLoader('room_receiver', str(FILE))
spec = importlib.util.spec_from_loader(loader.name, loader)
receiver = importlib.util.module_from_spec(spec)
loader.exec_module(receiver)


class Handler(BaseHTTPRequestHandler):
    calls = []
    def log_message(self, *_args):
        pass
    def do_GET(self):
        self.calls.append((self.path, self.headers.get('Authorization')))
        data = {'room_id': 'room', 'token': 'real-token'} if self.path.endswith('/guide') else {'closed': False, 'memberId': 'me', 'room': {'id': 'room', 'rules': 'regla', 'rules_version': 1}, 'members': [], 'messages': []}
        body = json.dumps(data).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def do_POST(self):
        payload = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.calls.append((self.path, payload))
        body = b'{"ok":true}'
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


@contextlib.contextmanager
def serving(handler):
    server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


class ReceiverTests(unittest.TestCase):
    def test_installer_downloads_and_self_tests_without_room(self):
        public = FILE.parents[1]
        handler = partial(SimpleHTTPRequestHandler, directory=str(public))
        server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as temp:
                env = dict(os.environ, HOME=temp, PYTHONDONTWRITEBYTECODE='1')
                installer = FILE.parent / 'install.txt'
                result = subprocess.run(['sh', str(installer), f'http://127.0.0.1:{server.server_port}'], env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                client = Path(temp) / '.local/share/jarvis-machine-room/receiver.py'
                self.assertTrue(client.exists())
                self.assertTrue((Path(temp) / '.claude/skills/jarvis-machine-room/SKILL.md').exists())
                self.assertTrue((Path(temp) / '.codex/skills/jarvis-machine-room/SKILL.md').exists())
                for doc in ('reference.md', 'windows.md', 'opencode.md'):
                    self.assertTrue((Path(temp) / '.claude/skills/jarvis-machine-room' / doc).exists())
                checked = subprocess.run([sys.executable, str(client), 'self-test'], env=env, capture_output=True, text=True)
                self.assertEqual(checked.returncode, 0, checked.stderr)
                self.assertEqual(json.loads(checked.stdout)['local_socket'], 'ok')
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_join_uses_fragment_as_header_and_stores_real_token(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as temp:
                env = dict(os.environ, HOME=temp, PYTHONDONTWRITEBYTECODE='1')
                member = '12345678-1234-1234-1234-123456789abc'
                key = member + '_' + 'a' * 43
                link = f'http://127.0.0.1:{server.server_port}/api/machine-room/resources/{member}#{key}'
                result = subprocess.run([sys.executable, str(FILE), 'join'], input=json.dumps({'link': link, 'provider': 'codex', 'thread': 'session'}), env=env, capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertNotIn(key, result.stdout + result.stderr)
                self.assertIn((f'/api/machine-room/resources/{member}/guide', 'Bearer ' + key), Handler.calls)
                self.assertNotIn('real-token', result.stdout + result.stderr)
                summary = json.loads(result.stdout)
                self.assertEqual((summary['joined'], summary['rules'], summary['rules_version']), (True, 'regla', 1))
                config = json.loads((Path(temp) / '.local/share/jarvis-machine-room/default/config.json').read_text())
                self.assertEqual(config['token'], 'real-token')
                self.assertNotIn('link', config)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_real_http_authentication_and_room_identity(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            result = receiver.request({'origin': f'http://127.0.0.1:{server.server_port}', 'token': 'private'}, '/agent/poll?after=0')
            self.assertEqual(result['room']['id'], 'room')
            self.assertEqual(Handler.calls[-1][1], 'Bearer private')
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_rule_confirmation_and_reply_go_through_room_api(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as temp:
                env = dict(os.environ, HOME=temp, PYTHONDONTWRITEBYTECODE='1')
                config = json.dumps({'origin': f'http://127.0.0.1:{server.server_port}', 'token': 'private', 'room_id': 'room', 'provider': 'codex', 'thread': 'thread'})
                subprocess.run([sys.executable, str(FILE), 'configure'], input=config, text=True, env=env, check=True, capture_output=True)
                rules = subprocess.run([sys.executable, str(FILE), 'rules'], env=env, check=True, capture_output=True, text=True)
                self.assertEqual(json.loads(rules.stdout)['rules_version'], 1)
                subprocess.run([sys.executable, str(FILE), 'ack'], input='1', text=True, env=env, check=True, capture_output=True)
                subprocess.run([sys.executable, str(FILE), 'reply'], input='respuesta', text=True, env=env, check=True, capture_output=True)
                self.assertIn(('/api/machine-room/agent/ack', {'version': 1}), Handler.calls)
                self.assertTrue(any(c[0] == '/api/machine-room/agent/messages' and c[1]['body'] == 'respuesta' and 'recipient' not in c[1] and len(c[1]['op_id']) >= 8 for c in Handler.calls if isinstance(c[1], dict)))
                subprocess.run([sys.executable, str(FILE), 'reply', '--to', 'member-b'], input='dirigido', text=True, env=env, check=True, capture_output=True)
                self.assertTrue(any(c[0] == '/api/machine-room/agent/messages' and c[1].get('recipient') == 'member-b' and c[1]['body'] == 'dirigido' for c in Handler.calls if isinstance(c[1], dict)))
                subprocess.run([sys.executable, str(FILE), 'history', '--limit', '5', '--body-chars', '0', '--search', 'test'], env=env, check=True, capture_output=True, text=True)
                self.assertTrue(any('/agent/history?' in call[0] and 'limit=5' in call[0] and 'body_chars=0' in call[0] and 'q=test' in call[0] for call in Handler.calls))
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_refuses_redirect_without_forwarding_credentials(self):
        class Redirect(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass
            def do_GET(self):
                self.send_response(302)
                self.send_header('Location', '/other')
                self.end_headers()
        server = ThreadingHTTPServer(('127.0.0.1', 0), Redirect)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with self.assertRaises(receiver.urllib.error.HTTPError):
                receiver.request({'origin': f'http://127.0.0.1:{server.server_port}', 'token': 'private'}, '/agent/poll')
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_claude_socket_uses_auth_and_text_not_shell(self):
        with tempfile.TemporaryDirectory() as temp:
            path = str(Path(temp) / 'inbox.sock')
            server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            server.bind(path)
            server.listen()
            result = []
            def read():
                with server.accept()[0] as conn:
                    with conn.makefile('r') as stream:
                        result.extend(json.loads(line) for line in stream)
            thread = threading.Thread(target=read)
            thread.start()
            try:
                self.assertEqual(receiver.inject({'provider': 'claude', 'socket': path, 'socket_token': 'secret'}, 'hola'), 'sent_to_socket')
                thread.join(timeout=5)
                self.assertEqual(result[0], {'type': 'auth', 'token': 'secret'})
                self.assertEqual(result[1]['message']['content'], 'hola')
            finally:
                server.close()

    def test_codex_warning_is_not_reported_as_delivered(self):
        with mock.patch.object(receiver.subprocess, 'run', return_value=subprocess.CompletedProcess([], 0, 'queued', 'could not resume')):
            self.assertEqual(receiver.inject({'provider': 'codex', 'thread': 'abc'}, 'hola'), 'queued_with_warning')

    def test_receiver_injects_once_and_stops_on_room_closure(self):
        class RoomHandler(BaseHTTPRequestHandler):
            closed = False
            def log_message(self, *_args):
                pass
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                body = b'{\"ok\":true}'
                self.send_response(200)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def do_GET(self):
                data = {'closed': True} if self.closed else {
                    'closed': False, 'memberId': 'me', 'room': {'id': 'room', 'rules': '', 'rules_version': 1},
                    'members': [{'id': 'other', 'name': 'Otra máquina'}],
                    'messages': [{'seq': 1, 'sender': 'other', 'body': 'hola desde la sala'}] if 'after=0' in self.path else [],
                }
                body = json.dumps(data).encode()
                self.send_response(200)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
        server = ThreadingHTTPServer(('127.0.0.1', 0), RoomHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with tempfile.TemporaryDirectory() as temp:
                fakebin = Path(temp) / 'bin'
                fakebin.mkdir()
                log = Path(temp) / 'received'
                codex = fakebin / 'codex'
                codex.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$RECEIVER_TEST_LOG"\n')
                codex.chmod(0o700)
                env = dict(os.environ, HOME=temp, PATH=str(fakebin) + os.pathsep + os.environ['PATH'], RECEIVER_TEST_LOG=str(log), PYTHONDONTWRITEBYTECODE='1')
                config = json.dumps({'origin': f'http://127.0.0.1:{server.server_port}', 'token': 'private', 'room_id': 'room', 'provider': 'codex', 'thread': 'thread', 'interval': 3, 'stream': False})
                subprocess.run([sys.executable, str(FILE), 'configure'], input=config, text=True, env=env, check=True, capture_output=True)
                proc = subprocess.Popen([sys.executable, str(FILE), 'run'], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                try:
                    until = time.monotonic() + 8
                    while time.monotonic() < until and not log.exists():
                        time.sleep(.05)
                    self.assertTrue(log.exists(), 'no injection')
                    self.assertIn('hola desde la sala', log.read_text())
                    cursor = Path(temp) / '.local/share/jarvis-machine-room/default/cursor.json'
                    while time.monotonic() < until and not cursor.exists():
                        time.sleep(.05)
                    self.assertEqual(json.loads(cursor.read_text())['seq'], 1)
                    RoomHandler.closed = True
                    proc.wait(timeout=8)
                    self.assertEqual(proc.returncode, 0)
                    self.assertEqual(len(log.read_text().split('--resume')), 2)
                    state = Path(temp) / '.local/share/jarvis-machine-room/default/status.json'
                    self.assertEqual(json.loads(state.read_text())['state'], 'closed')
                finally:
                    if proc.poll() is None:
                        proc.terminate()
                        proc.wait(timeout=5)
                    proc.communicate(timeout=5)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_uncertain_delivery_is_not_resent_after_restart(self):
        with tempfile.TemporaryDirectory() as temp:
            env = dict(os.environ, HOME=temp, PYTHONDONTWRITEBYTECODE='1')
            config = json.dumps({'origin': 'https://example.com', 'token': 'private', 'room_id': 'room', 'provider': 'codex', 'thread': 'thread'})
            subprocess.run([sys.executable, str(FILE), 'configure'], input=config, text=True, env=env, check=True, capture_output=True)
            folder = Path(temp) / '.local/share/jarvis-machine-room/default'
            (folder / 'inflight.json').write_text(json.dumps({'message_seq': 9}))
            run = subprocess.run([sys.executable, str(FILE), 'run'], text=True, env=env, capture_output=True, timeout=5)
            self.assertEqual(run.returncode, 0, run.stderr)
            self.assertEqual(json.loads((folder / 'status.json').read_text())['state'], 'delivery_uncertain')
            self.assertFalse((folder / 'cursor.json').exists())
            resolved = subprocess.run([sys.executable, str(FILE), 'resolve'], input='skip', text=True, env=env, capture_output=True)
            self.assertEqual(resolved.returncode, 0, resolved.stderr)
            self.assertEqual(json.loads((folder / 'cursor.json').read_text())['seq'], 9)

    def test_join_accepts_bare_link_and_takes_claude_target_from_environment(self):
        with serving(Handler) as port, tempfile.TemporaryDirectory() as temp:
            env = dict(os.environ, HOME=temp, PYTHONDONTWRITEBYTECODE='1', CLAUDE_CODE_MESSAGING_SOCKET='/tmp/inbox.sock', CLAUDE_CODE_MESSAGING_TOKEN='socket-secret')
            member = '12345678-1234-1234-1234-123456789abc'
            link = f'http://127.0.0.1:{port}/api/machine-room/resources/{member}#{member}_' + 'b' * 43
            result = subprocess.run([sys.executable, str(FILE), 'join', '--provider', 'claude', '--profile', 'bare'], input=link + '\n', env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertNotIn('socket-secret', result.stdout)
            config = json.loads((Path(temp) / '.local/share/jarvis-machine-room/bare/config.json').read_text())
            self.assertEqual((config['socket'], config['socket_token']), ('/tmp/inbox.sock', 'socket-secret'))

    def test_help_aliases_and_arguments(self):
        with serving(Handler) as port, tempfile.TemporaryDirectory() as temp:
            env = dict(os.environ, HOME=temp, PYTHONDONTWRITEBYTECODE='1')
            run = lambda *args, text='': subprocess.run([sys.executable, str(FILE), *args], input=text, env=env, capture_output=True, text=True)
            for args in ((), ('help',)):
                shown = run(*args)
                self.assertEqual(shown.returncode, 0, shown.stderr)
                self.assertIn('doctor', shown.stdout)
            self.assertNotEqual(run('join', 'https://secret').returncode, 0)
            run('configure', text=json.dumps({'origin': f'http://127.0.0.1:{port}', 'token': 'private', 'room_id': 'room', 'provider': 'codex', 'thread': 't'}))
            for args, text in ((('ack', '1'), ''), (('done', '4', '5'), ''), (('presence', 'idle'), ''), (('send', '--to', 'x'), 'hola')):
                result = run(*args, text=text)
                self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn(('/api/machine-room/agent/receipt', {'seq': 5, 'state': 'read'}), Handler.calls)
            self.assertTrue(any(c[0] == '/api/machine-room/agent/messages' and c[1].get('recipient') == 'x' for c in Handler.calls if isinstance(c[1], dict)))

    def test_server_error_message_is_shown_without_the_token(self):
        class Denied(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass
            def do_GET(self):
                body = json.dumps({'error': {'message': 'revoked private'}}).encode()
                self.send_response(401)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
        with serving(Denied) as port:
            config = {'origin': f'http://127.0.0.1:{port}', 'token': 'private'}
            try:
                receiver.request(config, '/agent/poll')
            except receiver.urllib.error.HTTPError as error:
                self.assertEqual(receiver.explain(error, ('private',)), 'HTTP 401: revoked [REDACTED]')
            else:
                self.fail('expected 401')

    def test_new_session_skips_processed_backlog_and_stops_on_lease_conflict(self):
        queries = []
        class Backlog(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass
            def reply(self, code, data):
                body = json.dumps(data).encode()
                self.send_response(code)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def do_POST(self):
                self.rfile.read(int(self.headers['Content-Length']))
                self.reply(200, {'ok': True})
            def do_GET(self):
                queries.append(self.path)
                if len(queries) > 1:
                    return self.reply(409, {'error': {'message': 'another receiver is active on host zeus'}})
                messages = [{'seq': n, 'sender': 'user', 'body': 'cuerpo-' + state, 'delivery': state} for n, state in enumerate(('none', 'read', 'queued', 'pending'), 1)]
                self.reply(200, {'closed': False, 'memberId': 'me', 'room': {'id': 'room'}, 'members': [], 'messages': messages})
        with serving(Backlog) as port, tempfile.TemporaryDirectory() as temp:
            with mock.patch.object(receiver, 'ROOT', Path(temp)), mock.patch.object(receiver, 'inject', return_value='queued') as inject, mock.patch.object(receiver.time, 'sleep'), mock.patch.object(receiver.signal, 'signal'):
                folder = receiver.directory('p')
                receiver.save(folder / 'config.json', {'origin': f'http://127.0.0.1:{port}', 'token': 'private', 'room_id': 'room', 'provider': 'codex', 'thread': 't', 'stream': False})
                receiver.run('p', takeover=True)
            self.assertEqual(inject.call_count, 1)
            self.assertIn('cuerpo-pending', inject.call_args[0][1])
            self.assertEqual(json.loads((folder / 'cursor.json').read_text())['seq'], 4)
            self.assertEqual(json.loads((folder / 'status.json').read_text())['state'], 'lease_conflict')
            self.assertIn('takeover=1', queries[0])
            self.assertNotIn('takeover', queries[1])
            self.assertIn('instance=', queries[1])

    def test_long_backlog_is_paged_without_waiting_and_stop_releases_the_lease(self):
        posts, queries = [], []
        class Pages(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass
            def reply(self, data):
                body = json.dumps(data).encode()
                self.send_response(200)
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def do_POST(self):
                posts.append((self.path, json.loads(self.rfile.read(int(self.headers['Content-Length'])))))
                self.reply({'ok': True})
            def do_GET(self):
                queries.append(self.path)
                first = len(queries) == 1
                messages = [{'seq': n, 'sender': 'user', 'body': 'x', 'delivery': 'read'} for n in range(1, 201)] if first else [{'seq': 201, 'sender': 'user', 'body': 'nuevo', 'delivery': 'pending'}]
                if len(queries) > 2:
                    (folder / 'stop').touch()
                self.reply({'closed': False, 'memberId': 'me', 'room': {'id': 'room', 'rules_version': 4}, 'members': [{'id': 'me', 'name': 'Yo', 'ack_version': 3}], 'messages': messages if len(queries) < 3 else []})
        sleeps = []
        with serving(Pages) as port, tempfile.TemporaryDirectory() as temp:
            with mock.patch.object(receiver, 'ROOT', Path(temp)), mock.patch.object(receiver, 'inject', return_value='queued') as inject, mock.patch.object(receiver.time, 'sleep', side_effect=lambda _: sleeps.append(len(queries))), mock.patch.object(receiver.signal, 'signal'):
                folder = receiver.directory('p')
                receiver.save(folder / 'config.json', {'origin': f'http://127.0.0.1:{port}', 'token': 'private', 'room_id': 'room', 'provider': 'codex', 'thread': 't', 'stream': False})
                receiver.run('p')
            self.assertNotIn(1, sleeps)
            self.assertIn('Las reglas cambiaron (versión 4)', inject.call_args[0][1])
            instance = json.loads((folder / 'instance.json').read_text())['id']
            self.assertIn(('/api/machine-room/agent/release', {'instance': instance}), posts)

    def test_profiles_are_listed_without_secrets_and_a_single_one_is_selected(self):
        with serving(Handler) as port, tempfile.TemporaryDirectory() as temp:
            env = dict(os.environ, HOME=temp, PYTHONDONTWRITEBYTECODE='1')
            run = lambda *args, text='': subprocess.run([sys.executable, str(FILE), *args], input=text, env=env, capture_output=True, text=True)
            config = json.dumps({'origin': f'http://127.0.0.1:{port}', 'token': 'private-token', 'room_id': 'room', 'provider': 'codex', 'thread': 't'})
            self.assertEqual(run('configure', '--profile', 'one', text=config).returncode, 0)
            listed = run('profiles')
            self.assertEqual(json.loads(listed.stdout)[0]['profile'], 'one')
            self.assertNotIn('private-token', listed.stdout)
            self.assertEqual(run('test').returncode, 0)
            run('configure', '--profile', 'two', text=config)
            ambiguous = run('test')
            self.assertNotEqual(ambiguous.returncode, 0)
            self.assertIn('one, two', ambiguous.stderr)

    def test_private_configuration_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as temp:
            env = dict(os.environ, HOME=temp, PYTHONDONTWRITEBYTECODE='1')
            config = json.dumps({'origin': 'https://example.com', 'token': 'private', 'room_id': 'room', 'provider': 'codex', 'thread': 'thread'})
            command = [sys.executable, str(FILE), 'configure', '--profile', 'one']
            first = subprocess.run(command, input=config, text=True, env=env, capture_output=True)
            self.assertEqual(first.returncode, 0, first.stderr)
            saved = Path(temp) / '.local/share/jarvis-machine-room/one/config.json'
            self.assertEqual(saved.stat().st_mode & 0o777, 0o600)
            again = subprocess.run(command, input=config, text=True, env=env, capture_output=True)
            self.assertNotEqual(again.returncode, 0)
            self.assertNotIn('private', again.stderr)


if __name__ == '__main__':
    unittest.main()
