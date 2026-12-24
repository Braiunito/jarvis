"""El servicio de dictado sin su modelo: qué acepta, cuándo se enciende y cómo se levanta si se cae."""
import http.client
import json
import os
import sys
import threading
import time
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'apps' / 'dictation'))
import model  # noqa: E402
import server  # noqa: E402


def pretend(pipe):
    """En vez del modelo: dice cuántas muestras ha oído. Con 7777 se muere, con 9999 se muere sólo la primera vez."""
    pipe.send('listo')
    while True:
        try:
            audio = pipe.recv_bytes()
        except EOFError:
            return
        samples = len(audio) // 2
        flag = os.environ.get('DICTATION_TEST_FLAG', '')
        if samples == 7777 or (samples == 9999 and not os.path.exists(flag)):
            open(flag, 'w').close()
            os._exit(1)
        pipe.send(f'{samples} muestras')


def broken(pipe):
    raise SystemExit(1)


class Service(unittest.TestCase):
    def start(self, target=pretend, idle=60):
        self.listener = server.Listener(target=target, idle=idle)
        self.http = ThreadingHTTPServer(('127.0.0.1', 0), server.handler(self.listener))
        self.http.daemon_threads = True
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        self.addCleanup(self.http.server_close)
        self.addCleanup(self.http.shutdown)
        self.addCleanup(self.listener._stop)

    def ask(self, method, path, body=None, headers=None):
        connection = http.client.HTTPConnection('127.0.0.1', self.http.server_address[1], timeout=20)
        connection.request(method, path, body, headers or {})
        response = connection.getresponse()
        answer = response.status, json.loads(response.read())
        connection.close()
        return answer

    def test_starts_cold_and_wakes_up_with_the_first_phrase(self):
        self.start()
        self.assertEqual(self.ask('GET', '/health'), (200, {'ok': True, 'loaded': False}))
        self.assertEqual(self.ask('POST', '/transcribe', bytes(32000)), (200, {'text': '16000 muestras'}))
        self.assertEqual(self.ask('GET', '/health')[1]['loaded'], True)

    def test_warming_answers_at_once_and_loads_behind(self):
        self.start()
        self.assertEqual(self.ask('POST', '/warm')[0], 202)
        deadline = time.monotonic() + 10
        while not self.listener.loaded and time.monotonic() < deadline:
            time.sleep(0.02)
        self.assertTrue(self.listener.loaded)

    def test_lets_go_of_the_model_when_nobody_talks(self):
        self.start(idle=0.3)
        self.ask('POST', '/transcribe', bytes(32000))
        self.listener.sweep()
        self.assertTrue(self.listener.loaded)
        time.sleep(0.4)
        self.listener.sweep()
        self.assertFalse(self.listener.loaded)
        self.assertEqual(self.ask('POST', '/transcribe', bytes(32000))[0], 200)

    def test_refuses_what_is_not_a_phrase_without_waking_the_model(self):
        self.start()
        self.assertEqual(self.ask('POST', '/transcribe', bytes(32001))[0], 400)
        self.assertEqual(self.ask('POST', '/transcribe', None, {'Content-Length': str(41 * 32000)})[0], 413)
        self.assertEqual(self.ask('POST', '/transcribe', None, {'Content-Length': 'x'})[0], 411)
        self.assertEqual(self.ask('POST', '/transcribe', bytes(100)), (200, {'text': ''}))
        self.assertEqual(self.ask('POST', '/otra', b'')[0], 404)
        self.assertFalse(self.listener.loaded)

    def test_a_crash_is_retried_once_and_does_not_poison_the_next(self):
        flag = f'/tmp/dictation-test-{os.getpid()}'
        os.environ['DICTATION_TEST_FLAG'] = flag
        self.addCleanup(lambda: Path(flag).unlink(missing_ok=True))
        self.start()
        self.assertEqual(self.ask('POST', '/transcribe', bytes(2 * 9999)), (200, {'text': '9999 muestras'}))
        self.assertEqual(self.ask('POST', '/transcribe', bytes(2 * 7777))[0], 503)
        self.assertEqual(self.ask('POST', '/transcribe', bytes(32000))[0], 200)

    def test_a_model_that_does_not_load_says_so(self):
        self.start(target=broken)
        self.assertEqual(self.ask('POST', '/transcribe', bytes(32000)), (503, {'error': 'el modelo no ha podido cargarse'}))

    def test_phrases_at_the_same_time_each_get_their_own_text(self):
        self.start()
        answers = {}
        sizes = range(5000, 5000 + server.WAITING)
        threads = [threading.Thread(target=lambda n=n: answers.update({n: self.ask('POST', '/transcribe', bytes(2 * n))})) for n in sizes]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(answers, {n: (200, {'text': f'{n} muestras'}) for n in sizes})

    def test_the_note_for_the_small_networks_is_a_well_formed_model_property(self):
        note = model.one_thread()
        self.assertEqual((note[0] >> 3, note[0] & 7, note[1]), (14, 2, len(note) - 2))
        self.assertEqual(json.loads(note[note.index(b'{'):]), {'session_options': {'intra_op_num_threads': 1}})

    def test_vocabulary_ignores_comments_and_repeats(self):
        self.assertEqual(server.vocabulary('# nota\nDocker\n\nReact\nDocker\n', 'Zeus, React , '), ['Docker', 'React', 'Zeus'])


if __name__ == '__main__':
    unittest.main()
