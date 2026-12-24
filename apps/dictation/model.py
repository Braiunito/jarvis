"""Baja el modelo al construir la imagen, fijado por revisión y comprobado fichero a fichero.

NVIDIA Parakeet TDT 0.6B v3 (CC-BY-4.0), en la conversión a ONNX de sherpa-onnx.

Después les pone a las dos redes pequeñas una nota para ONNX Runtime: un solo hilo. sherpa-onnx les da los
mismos que a la grande, y como se consultan en cada instante del audio, se pasan la frase girando en vacío:
en una máquina ocupada, 3,3 s por frase en vez de 1,2, con el mismo texto y más del doble de CPU.
"""
import hashlib
import os
import sys
import urllib.request

SOURCE = 'https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/1b9656b62082e659d631466eedad15e7fa75b2e0'
FILES = {
    'encoder.int8.onnx': '75746d7d8c3c386eb12e4a853f97bc821c577f2635aba078777ed3466c5dfd2f',
    'decoder.int8.onnx': '0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5',
    'joiner.int8.onnx': 'cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98',
    'tokens.txt': 'd58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d',
    'bpe.vocab': '41d5e71b3591642eff088151efd7acd4e750124cc0054c8ba9fa3245187a4804',
}

SMALL = ('decoder.int8.onnx', 'joiner.int8.onnx')


def field(number, data):
    """Un campo de protobuf con bytes dentro, de menos de 128."""
    assert len(data) < 128
    return bytes([number << 3 | 2, len(data)]) + data


def one_thread():
    """Un `metadata_props` (el campo 14 de un modelo ONNX). Añadirlo al final vale: protobuf junta lo repetido."""
    return field(14, field(1, b'ort_config') + field(2, b'{"session_options":{"intra_op_num_threads":1}}'))


def main(folder):
    os.makedirs(folder, exist_ok=True)
    for name, expected in FILES.items():
        digest = hashlib.sha256()
        with urllib.request.urlopen(f'{SOURCE}/{name}', timeout=60) as source, open(os.path.join(folder, name), 'wb') as target:
            while chunk := source.read(1 << 20):
                digest.update(chunk)
                target.write(chunk)
        if digest.hexdigest() != expected:
            sys.exit(f'{name} no es el fichero que se esperaba')
        print(name, 'bien', flush=True)
    for name in SMALL:
        with open(os.path.join(folder, name), 'ab') as target:
            target.write(one_thread())


if __name__ == '__main__':
    main(sys.argv[1])
