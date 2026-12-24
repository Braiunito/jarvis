"""El dictado: entra audio, sale texto. Nada más, y nada se guarda.

Escucha sólo al core, en una red sin salida a internet. El modelo (Parakeet v3, 640 MB) ocupa más de
un giga de memoria mientras está cargado, así que vive en un proceso hijo que nace cuando alguien
abre el micrófono y muere tras un rato sin usarse: apagado, esto pesa lo que un Python vacío.

    GET  /health       {"ok": true, "loaded": false}
    POST /warm         empieza a cargar el modelo; contesta enseguida
    POST /transcribe   PCM de 16 bits, mono, 16 kHz → {"text": "…"}

Ni el audio ni el texto se escriben en ningún registro.
"""
import json
import multiprocessing
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

RATE = 16_000
MAX_SECONDS = 40
MIN_SECONDS = 0.2
WAITING = 6

MODEL = os.environ.get('JARVIS_DICTATION_MODEL', '/modelo')
WORDS_FILE = os.environ.get('JARVIS_DICTATION_VOCABULARY', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'vocabulary.txt'))
WORDS = os.environ.get('JARVIS_DICTATION_WORDS', '')
THREADS = int(os.environ.get('JARVIS_DICTATION_THREADS') or 4)
IDLE_SECONDS = float(os.environ.get('JARVIS_DICTATION_IDLE_SECONDS') or 900)
LOAD_SECONDS = 60
ANSWER_SECONDS = 60


def vocabulary(text, extra=''):
    """Las palabras que se esperan, una por línea y sin repetir. Lo que empieza por # es un comentario."""
    lines = [line.strip() for line in text.splitlines()] + [word.strip() for word in extra.split(',')]
    return list(dict.fromkeys(line for line in lines if line and not line.startswith('#')))


def engine(pipe):
    """El proceso que tiene el modelo. Recibe audio y devuelve texto hasta que le cierran la puerta."""
    import tempfile

    # Para que se lea la nota que `model.py` les deja a las redes pequeñas. Tiene que estar antes de cargar nada.
    os.environ['ORT_LOAD_CONFIG_FROM_MODEL'] = '1'

    import numpy
    import sherpa_onnx

    with open(WORDS_FILE, encoding='utf-8') as source:
        words = vocabulary(source.read(), WORDS)
    options = {}
    with tempfile.NamedTemporaryFile('w', suffix='.txt', encoding='utf-8') as hotwords:
        if words:
            hotwords.write('\n'.join(words) + '\n')
            hotwords.flush()
            options = {
                'decoding_method': 'modified_beam_search', 'max_active_paths': 2,
                'hotwords_file': hotwords.name, 'hotwords_score': 2.0,
                'modeling_unit': 'bpe', 'bpe_vocab': f'{MODEL}/bpe.vocab',
            }
        recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
            f'{MODEL}/encoder.int8.onnx', f'{MODEL}/decoder.int8.onnx', f'{MODEL}/joiner.int8.onnx', f'{MODEL}/tokens.txt',
            num_threads=THREADS, model_type='nemo_transducer', **options)
    pipe.send('listo')
    while True:
        try:
            audio = pipe.recv_bytes()
        except EOFError:
            return
        stream = recognizer.create_stream()
        stream.accept_waveform(RATE, numpy.frombuffer(audio, dtype='<i2').astype('float32') / 32768)
        recognizer.decode_stream(stream)
        pipe.send(stream.result.text.strip())


class Unavailable(Exception):
    pass


class Listener:
    """El dueño del proceso con el modelo: lo enciende, le habla de uno en uno y lo apaga."""

    def __init__(self, target=engine, idle=IDLE_SECONDS):
        self._target = target
        self._idle = idle
        self._lock = threading.Lock()
        self._process = None
        self._pipe = None
        self._used = 0.0
        self._waiting = 0
        self._count = threading.Lock()

    @property
    def loaded(self):
        process = self._process
        return bool(process and process.is_alive())

    def _start(self):
        if self.loaded:
            return
        self._stop()
        context = multiprocessing.get_context('spawn')
        self._pipe, theirs = context.Pipe()
        self._process = context.Process(target=self._target, args=(theirs,), daemon=True)
        self._process.start()
        theirs.close()
        try:
            ready = self._pipe.poll(LOAD_SECONDS) and self._pipe.recv()
        except (EOFError, OSError):
            ready = False
        if not ready:
            self._stop()
            raise Unavailable('el modelo no ha podido cargarse')

    def _stop(self):
        if self._pipe:
            self._pipe.close()
        if self._process:
            self._process.kill()
            self._process.join()
        self._pipe = self._process = None

    def warm(self):
        with self._lock:
            self._start()
            self._used = time.monotonic()

    def hear(self, audio):
        with self._count:
            if self._waiting >= WAITING:
                raise Unavailable('hay demasiado audio esperando')
            self._waiting += 1
        try:
            with self._lock:
                # Un proceso muerto a medias se levanta otra vez, una sola: a la segunda es el audio.
                for attempt in (1, 2):
                    self._start()
                    try:
                        self._pipe.send_bytes(audio)
                        if not self._pipe.poll(ANSWER_SECONDS):
                            raise EOFError
                        return self._pipe.recv()
                    except (EOFError, OSError) as error:
                        self._stop()
                        if attempt == 2:
                            raise Unavailable('el modelo se ha caído') from error
                    finally:
                        self._used = time.monotonic()
        finally:
            with self._count:
                self._waiting -= 1

    def sweep(self):
        """Apaga el modelo si nadie lo usa. No espera: si está ocupado, es que se usa."""
        if not self.loaded or time.monotonic() - self._used < self._idle:
            return
        if self._lock.acquire(blocking=False):
            try:
                if time.monotonic() - self._used >= self._idle:
                    self._stop()
            finally:
                self._lock.release()


def handler(listener):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'
        timeout = 30

        def _answer(self, status, body):
            data = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(data)))
            if status >= 400:
                # Puede quedar cuerpo sin leer: la conexión no sirve para otra petición.
                self.send_header('Connection', 'close')
                self.close_connection = True
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path != '/health':
                return self._answer(404, {'error': 'no existe'})
            return self._answer(200, {'ok': True, 'loaded': listener.loaded})

        def do_POST(self):
            if self.path == '/warm':
                threading.Thread(target=self._warm, daemon=True).start()
                return self._answer(202, {'ok': True})
            if self.path != '/transcribe':
                return self._answer(404, {'error': 'no existe'})
            try:
                size = int(self.headers.get('Content-Length', ''))
            except ValueError:
                return self._answer(411, {'error': 'falta Content-Length'})
            if size > MAX_SECONDS * RATE * 2:
                return self._answer(413, {'error': f'el audio pasa de {MAX_SECONDS} segundos'})
            if size < 0 or size % 2:
                return self._answer(400, {'error': 'no es PCM de 16 bits'})
            audio = self.rfile.read(size)
            if len(audio) != size:
                return self._answer(400, {'error': 'el audio ha llegado a medias'})
            if size < MIN_SECONDS * RATE * 2:
                return self._answer(200, {'text': ''})
            try:
                return self._answer(200, {'text': listener.hear(audio)})
            except Unavailable as error:
                return self._answer(503, {'error': str(error)})

        @staticmethod
        def _warm():
            try:
                listener.warm()
            except Unavailable as error:
                print(f'[dictado] {error}', flush=True)

        def log_message(self, *_):
            """Sin registro por petición: aquí sólo pasa la voz de alguien."""

    return Handler


def main():
    listener = Listener()

    def sweeper():
        while True:
            time.sleep(15)
            listener.sweep()

    threading.Thread(target=sweeper, daemon=True).start()
    port = int(os.environ.get('JARVIS_DICTATION_PORT') or 8790)
    server = ThreadingHTTPServer((os.environ.get('JARVIS_DICTATION_BIND', '0.0.0.0'), port), handler(listener))
    server.daemon_threads = True
    print(f'[dictado] escuchando en {port}', flush=True)
    server.serve_forever()


if __name__ == '__main__':
    main()
